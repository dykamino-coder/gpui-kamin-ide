import { joinParts } from '@kamin/bridge-contracts/message-parts'
import type { SessionSocket } from '@kamin/bridge-client'
import { WIRE } from '@kamin/bridge-client/protocol'
import { MAX_BUFFER, MAX_FRAME } from '@kamin/bridge-contracts/socket-limits'
import type { WaitingReceipts } from './waiting-receipts.js'

// One UTF-16 code unit costs 1..3 UTF-8 bytes (a surrogate pair costs 4).
// Only encode when the bounds straddle the actual byte budget.
function fits(text: string, limit: number): boolean {
  return text.length <= limit && (text.length * 3 <= limit || new TextEncoder().encode(text).length <= limit)
}
function hostFrame(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const f = value as Record<string, unknown>
  if (f.kind === 'invoke-human-wait') return Number.isSafeInteger(f.id) && (f.id as number) > 0
    && typeof f.generation === 'string' && !!f.generation && f.generation.length <= 128
    && typeof f.waiting === 'boolean'
  if (f.kind === 'invoke-reply') return Number.isSafeInteger(f.id) && (f.id as number) > 0
    && typeof f.ok === 'boolean' && (f.generation === undefined || typeof f.generation === 'string')
  return f.kind === 'event' && typeof f.channel === 'string' && f.channel.length <= 256
    && (f.args === undefined || Array.isArray(f.args))
}

export function postFrame(socket: SessionSocket | undefined, frame: unknown, waiting: WaitingReceipts,
  fileView: (() => string | undefined) | undefined, announced: boolean): boolean {
  if (!socket || socket.readyState !== 1) {
    const diagnostic = frame as { kind?: unknown; channel?: unknown } | null
    if (diagnostic?.kind === 'invoke-diagnostic' || (diagnostic?.kind === 'send'
      && typeof diagnostic.channel === 'string' && diagnostic.channel.startsWith('diag:'))) return announced
    throw new Error('KBridge is disconnected; the request was not sent')
  }
  const f = frame as { kind?: string; channel?: string; args?: unknown[] } | null
  let outgoing = frame
  if (f?.kind === 'send' && f.channel === 'workspace:sync') outgoing = { ...f, args: waiting.sync(f.args, fileView?.()) }
  else if (f?.kind === 'send') {
    if (f.channel === 'workspace:file-panel' || /^file-(viewer|tree):(watch|unwatch)$/.test(f.channel ?? ''))
      outgoing = { ...f, fileViewId: fileView?.() || undefined }
  }
  // The first command of a connection names the page's workspace wire.
  const opening = !announced && (f?.kind === 'invoke' || f?.kind === 'send')
  if (opening) outgoing = { ...(outgoing as object), wire: WIRE.workspace }
  const text = JSON.stringify(outgoing)
  if (typeof text !== 'string') throw new Error('Invalid workspace frame')
  if (!fits(text, Math.min(MAX_FRAME, MAX_BUFFER - (socket.bufferedAmount ?? 0)))) throw new Error('Workspace output limit')
  socket.send(text)
  if (f?.kind === 'send') waiting.sent(f.channel, f.args)
  return announced || opening
}

// Each connection owns its partial replies. Only complete messages reach listeners.
export function readFrames(receive: (frame: unknown) => void, invalid: () => void) {
  const accept = joinParts(frame => hostFrame(frame) ? receive(frame) : invalid(), invalid, 'socket')
  return (data: string) => {
    if (!fits(data, MAX_FRAME)) return invalid()
    let frame: unknown
    try { frame = JSON.parse(data) } catch { return invalid() }
    accept(frame)
  }
}
