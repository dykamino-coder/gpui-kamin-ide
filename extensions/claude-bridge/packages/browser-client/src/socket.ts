import {
  webSocketPort,
  type SessionSocket,
  type SocketListener,
  type WebSocketLike,
} from '@kamin/bridge-client/transport/socket'
import { ReconnectSchedule } from '@kamin/bridge-client/transport/schedule'
import { SOCKET_OPEN_TIMEOUT_MS } from '@kamin/bridge-client/transport/policy'
import { joinParts } from '@kamin/bridge-contracts/message-parts'
import { MAX_BUFFER, MAX_FRAME } from '@kamin/bridge-contracts/socket-limits'
import { WIRE, readWireAnswer, readWireRefusal, type WireRefusal } from '@kamin/bridge-client/transport/wire-versions'
import { readWorkspaceSync, withFileView } from '@kamin/bridge-contracts/workspace-protocol'
import type { HostPort } from './host-port'
export type { HostPort } from './host-port'

// Cookie-authenticated /bridge WebSocket of a workspace host. Shared by the
// bundled browser UI and @kaminide/bridge-browser-client.

/** `authentication-required` (close 4001) and `closed` (4002/4008) are terminal; the rest retry with
 *  the Bridge client's one reconnect policy (@kamin/bridge-client ReconnectSchedule). */
export type ConnectionState = 'connecting' | 'connected' | 'offline' | 'authentication-required' | 'closed'
/** The subset of the DOM WebSocket the transport uses; tests and other runtimes may supply their own. */
export type BridgeSocketLike = Pick<WebSocket, 'readyState' | 'bufferedAmount' | 'send' | 'close' | 'onopen' | 'onclose' | 'onmessage' | 'onerror'>
export interface BridgeSocketOptions {
  /** Absolute ws:/wss: URL whose path is exactly /bridge. */
  url: string
  createSocket?: (url: string) => BridgeSocketLike
  onState?: (state: ConnectionState) => void
  /** Keeps the host's logical file view across reloads of this document. */
  fileViewIdentity?: { get(): string | undefined; set(id: string): void }
  /** The host and this page do not speak one workspace wire: the socket is
   *  closed for good (state `closed`) and this says which side to update. */
  onWireRefused?: (refusal: WireRefusal) => void
}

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

export type BridgeSocket = HostPort & Required<Pick<HostPort, 'onHostMessage' | 'onDisconnect'>> & {
  connect(): void
  dispose(): void
  /** The page is hidden but kept (back/forward cache): close the connection and
   *  stop reconnecting, keeping every subscription. */
  suspend(): void
  /** The kept page is shown again: reconnect the same transport; subscribers get
   *  `bridge:reconnected` and reconcile what changed while it was away. */
  resume(): void
}

/** Cookie-authenticated same-origin socket. Never buffers or replays commands. */
export function createBrowserSocket(options: BridgeSocketOptions): BridgeSocket {
  const url = new URL(options.url)
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search || url.hash
    || !url.pathname.endsWith('/bridge')) throw new Error('Invalid workspace socket URL')
  const messages = new Set<(frame: unknown) => void>()
  const disconnects = new Set<() => void>()
  // The package's socket port: the one WebSocket adapter of every Bridge client.
  const factory = webSocketPort(address =>
    (options.createSocket?.(address) ?? new WebSocket(address)) as unknown as WebSocketLike)
  let socket: SessionSocket | undefined
  const retry = new ReconnectSchedule()
  let deadline: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let suspended = false
  let connectedBefore = false
  // Whether this connection's first frame carried the page's workspace wire.
  let announced = false
  let state: unknown

  function clearDeadline(): void { clearTimeout(deadline); deadline = undefined }
  function release() {
    const current = socket
    socket = undefined
    // A closing WebSocket may outlive the page and retain unfinished replies.
    current?.release?.()
    return current
  }
  function lost(): void {
    for (const receive of disconnects) {
      try { receive() } catch (error) { console.error('[bridge] disconnect listener failed:', error) }
    }
  }
  function dispatch(frame: { kind: string; channel?: string; args?: unknown[] }) {
    for (const receive of messages) {
      try { receive(frame) } catch (error) { console.error('[bridge] host frame listener failed', frame.kind, frame.channel, error) }
    }
  }
  function schedule(): void {
    if (stopped || suspended || socket) return
    if (retry.schedule(connect)) options.onState?.('offline')
  }
  function connect(): void {
    if (stopped || suspended || socket) return
    retry.cancel()
    options.onState?.('connecting')
    if (stopped || suspended) return
    let current: SessionSocket
    const active = () => !stopped && socket === current
    // Each connection owns its partial replies. Only complete messages reach listeners.
    const end = (code: number) => {
      if (!active()) return
      release()
      clearDeadline()
      // Dropped before proving stable: keep the escalating backoff.
      retry.clearStability()
      const terminal = code === 4001 || code === 4002 || code === 4008
      stopped = terminal
      lost()
      if (terminal) options.onState?.(code === 4001 ? 'authentication-required' : 'closed')
      else schedule()
    }
    const invalid = () => {
      // The close handshake may stall or report 1006. Retire this generation
      // before another frame or a synthetic close can reach the client.
      try { end(4002) } finally { current.close(4002, 'Invalid host frame') }
    }
    // The host answers the page's wire (workspace:wire) or refuses it: either
    // way a wire neither side reads ends the connection for good.
    const refuse = (refusal: WireRefusal) => {
      if (!active()) return
      release()
      clearDeadline()
      stopped = true
      lost()
      current.close(4002, 'Workspace wire refused')
      options.onState?.('closed')
      options.onWireRefused?.(refusal)
    }
    const accept = joinParts(frame => {
      if (!hostFrame(frame)) return invalid()
      const f = frame as { kind: string; channel?: string; args?: { id?: unknown }[] }
      if (f.kind === 'event' && f.channel === 'workspace:wire') {
        const wire = readWireAnswer('workspace', f.args?.[0])
        if (!wire.ok) return refuse(wire.refusal)
      } else if (f.kind === 'event' && f.channel === 'workspace:wire-refused') {
        const refusal = readWireRefusal(f.args?.[0])
        if (refusal) return refuse(refusal)
      }
      if (f.kind === 'event' && f.channel === 'workspace:files-state' && typeof f.args?.[0]?.id === 'string') {
        options.fileViewIdentity?.set(f.args[0].id)
      }
      dispatch(f)
    }, invalid, 'socket')
    const listener: SocketListener = {
      open() {
        if (!active()) return
        announced = false
        clearDeadline()
        retry.armStability()
        options.onState?.('connected')
        if (connectedBefore) dispatch({ kind: 'event', channel: 'bridge:reconnected', args: [] })
        connectedBefore = true
      },
      message(raw) {
        if (!active()) return
        const data = raw.toString()
        let frame: unknown
        try {
          if (!fits(data, MAX_FRAME)) return invalid()
          frame = JSON.parse(data)
        } catch {
          return invalid()
        }
        accept(frame)
      },
      unreadable() { if (active()) invalid() },
      alive() { /* the WHATWG socket reports no pings */ },
      error() { /* close or connection deadline owns retry */ },
      close(code) { end(code) },
    }
    try { current = factory(url.href, listener) } catch { schedule(); return }
    socket = current
    deadline = setTimeout(() => {
      if (!active() || current.readyState === 1) return
      // Own the transition even when a stalled socket never emits close.
      release()
      current.close()
      lost()
      schedule()
    }, SOCKET_OPEN_TIMEOUT_MS)
  }
  return {
    connect,
    postMessage(frame) {
      if (!socket || socket.readyState !== 1 || stopped) {
        const diagnostic = frame as { kind?: unknown; channel?: unknown } | null
        if (diagnostic?.kind === 'invoke-diagnostic' || (diagnostic?.kind === 'send'
          && typeof diagnostic.channel === 'string' && diagnostic.channel.startsWith('diag:'))) return
        throw new Error('Workspace disconnected; command was not sent')
      }
      const f = frame as { kind?: string; channel?: string; args?: unknown[] } | null
      let outgoing = frame
      if (f?.kind === 'send' && options.fileViewIdentity) {
        const sync = f.channel === 'workspace:sync'
        if (sync || f.channel === 'workspace:file-panel' || /^(file-viewer|file-tree):(watch|unwatch)$/.test(f.channel ?? '')) {
          const fileViewId = options.fileViewIdentity.get()
          if (fileViewId) outgoing = sync ? { ...f, args: withFileView(readWorkspaceSync(f.args ?? []), fileViewId) } : { ...f, fileViewId }
        }
      }
      // The first command of a connection names the page's workspace wire.
      const opening = !announced && (f?.kind === 'invoke' || f?.kind === 'send')
      if (opening) outgoing = { ...(outgoing as object), wire: WIRE.workspace }
      const text = JSON.stringify(outgoing)
      if (typeof text !== 'string') throw new Error('Invalid workspace frame')
      if (!fits(text, Math.min(MAX_FRAME, MAX_BUFFER - (socket.bufferedAmount ?? 0)))) throw new Error('Workspace output limit')
      socket.send(text)
      if (opening) announced = true
    },
    // UI state lives only in this document; credentials never enter this API.
    getState: () => state,
    setState: value => { state = value },
    onHostMessage(receive) { messages.add(receive); return () => { messages.delete(receive) } },
    onDisconnect(receive) { disconnects.add(receive); return () => { disconnects.delete(receive) } },
    suspend() {
      if (stopped || suspended) return
      suspended = true
      retry.cancel()
      clearDeadline()
      const current = release()
      current?.close(1000, 'Page hidden')
      if (current) lost()
    },
    resume() {
      if (stopped || !suspended) return
      suspended = false
      retry.reset()
      connect()
    },
    dispose() {
      stopped = true
      retry.reset()
      clearDeadline()
      const current = release()
      current?.close(1000, 'Page ended')
      if (current) lost()
      messages.clear()
      disconnects.clear()
    },
  }
}
