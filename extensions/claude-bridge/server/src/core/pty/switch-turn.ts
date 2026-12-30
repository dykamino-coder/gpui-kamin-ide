import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import { fileSize } from '../utils/file-state'
import { createHash } from 'node:crypto'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { visitLinesBackwards } from '../conversation/log-read'
import type { EngineDriver } from './engine-driver'
import type { PtySession } from '../types/pty'
import { freezeShown, readShown, retainShown, shownText, type ShownMessage } from './switch-shown'
import { registeredTimers } from '../utils/registered-timers'
import { runtimeCounter } from '../utils/runtime-counters'

const { setTimeout } = registeredTimers('core.pty.switch-turn')

const turns = new Map<string, Map<string, ShownMessage>>()
runtimeCounter('switchTurns', () => turns.size)
const observed = new WeakSet<object>()

/** Capture semantic text actually sent to a client, never terminal escape sequences. */
export function observeSwitchTurn(message: ServerMessage): void {
  if (observed.has(message)) return
  observed.add(message)
  const frame = message as Readonly<Record<string, unknown>>
  const id = frame.sessionId
  if (typeof id !== 'string') return
  if (frame.type === 'jsonl:entries') {
    // Activity pulses do not own text. Only the durable feed can acknowledge
    // that an entire delivered fragment is already safe without recovery.
    const pending = turns.get(id)
    if (pending && Array.isArray(frame.entries))
      for (const [key, canonical] of readShown(frame.entries as JsonlEntry[])) {
        const delivered = pending.get(key)
        if (delivered && shownText(canonical).includes(shownText(delivered))) pending.delete(key)
      }
    return
  }
  if (frame.type !== 'streaming:entry' && frame.type !== 'streaming:delta') return
  let turn = turns.get(id)
  if (!turn) turns.set(id, (turn = new Map()))
  if (frame.type === 'streaming:entry') {
    const entry = frame.entry as JsonlEntry | undefined
    if (entry?.type !== 'assistant' || entry.isSidechain || !entry.message?.id) return
    const incoming = readShown([entry]).get(entry.message.id)!
    const prior = turn.get(entry.message.id)
    if (prior)
      for (const [index, text] of incoming.blocks)
        prior.blocks.set(index, retainShown(prior.blocks.get(index) ?? '', text))
    else turn.set(entry.message.id, incoming)
  } else if (frame.kind === 'text' && typeof frame.msgId === 'string' && typeof frame.appendText === 'string') {
    const message = turn.get(frame.msgId)
    const index = typeof frame.blockIdx === 'number' ? frame.blockIdx : 0
    if (message) message.blocks.set(index, (message.blocks.get(index) ?? '') + frame.appendText)
  }
}

export function forgetSwitchTurn(id: string): void {
  turns.delete(id)
}

function size(file: string | null): number {
  return file ? fileSize(file) : 0
}

export function missingText(
  sessionId: string,
  file: string | null,
  shown: Map<string, ShownMessage>,
  nativeOrigin: JsonlEntry['bridgeNativeOrigin'],
): JsonlEntry[] {
  if (!shown?.size) return []
  const recorded = new Map<string, string[]>()
  if (file)
    visitLinesBackwards(file, (line) => {
      let entry: JsonlEntry
      try {
        entry = JSON.parse(line) as JsonlEntry
      } catch {
        return false
      }
      const content = entry.message?.content
      if (entry.type === 'user' && !entry.isSidechain) {
        // The CLI's interruption notice and tool results belong to this turn.
        if (Array.isArray(content) && content.some((block) => block.type === 'tool_result')) return false
        const text =
          typeof content === 'string'
            ? content
            : content
                ?.filter((b) => b.type === 'text')
                .map((b) => b.text)
                .join('')
        if (text && !text.includes('[Request interrupted by user]')) return true
      }
      const key = entry.message?.id
      if (entry.type === 'assistant' && !entry.isSidechain && key && shown.has(key)) {
        const text =
          typeof content === 'string'
            ? content
            : (content
                ?.filter((b) => b.type === 'text')
                .map((b) => b.text)
                .join('') ?? '')
        const parts = recorded.get(key) ?? []
        parts.unshift(text)
        recorded.set(key, parts)
      }
      return false
    })
  const entries: JsonlEntry[] = []
  for (const [id, message] of shown) {
    const text = [...message.blocks]
      .sort(([a], [b]) => a - b)
      .map(([, value]) => value)
      .join('')
    if (!text) continue
    const native = recorded.get(id)?.join('') ?? ''
    if (native.includes(text)) continue
    const missing = native && text.startsWith(native) ? text.slice(native.length) : text
    const uuid = `bridge-interrupted-${createHash('sha256')
      .update(message.uuid + missing)
      .digest('hex')}`
    entries.push({
      type: 'assistant',
      uuid,
      timestamp: message.timestamp,
      sessionId,
      bridgeNativeOrigin: nativeOrigin,
      interruptedByUser: true,
      bridgeRecovery: {
        shownText: text,
        origin: {
          messageId: id,
          sourceUuid: message.uuid,
          start: text.length - missing.length,
          end: text.length,
        },
      },
      message: { id, role: 'assistant', content: [{ type: 'text', text: missing }] },
    })
  }
  return entries
}

/** What the client showed of a turn no engine works on, and `file` has not. */
export function unrecordedWords(
  chat: Pick<PtySession, 'id' | 'settingsDir'>,
  file: string | null,
  snapshot: unknown,
  origin: JsonlEntry['bridgeNativeOrigin'],
): JsonlEntry[] {
  return missingText(chat.id, file, freezeShown(chat, snapshot), origin)
}

/** Stop through the driver's normal mechanism; its native writer gets a bounded
 * grace period before teardown. A silent or stuck CLI cannot lose shown text. */
export async function settleSwitchTurn(
  session: PtySession,
  driver: EngineDriver,
  file: string | null,
  snapshot?: unknown,
  interrupt = true,
): Promise<{ entries: JsonlEntry[]; timedOut: boolean }> {
  const shown = freezeShown(session, snapshot, turns.get(session.id))
  // cliConversationId may already name the public Bridge conversation. The
  // driver owns the identity of the native process that produced this text.
  const nativeId = driver.openedNativeId?.(session)
  const nativeOrigin = nativeId ? { engine: driver.id, nativeId } : undefined
  const control = driver.switchTurn
  if (!interrupt || !control?.working(session))
    return { entries: missingText(session.id, file, shown, nativeOrigin), timedOut: false }
  let interrupted = false
  void Promise.resolve()
    .then(() => control.interrupt(session))
    .then(
      () => {
        interrupted = true
      },
      () => {},
    )
  const deadline = Date.now() + 2000
  let previous = size(file)
  let stableSince = Date.now()
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25))
    const current = size(file)
    if (current !== previous) {
      previous = current
      stableSince = Date.now()
    }
    if (interrupted && !control.working(session) && Date.now() - stableSince >= 200)
      return { entries: missingText(session.id, file, shown, nativeOrigin), timedOut: false }
  }
  return { entries: missingText(session.id, file, shown, nativeOrigin), timedOut: true }
}
