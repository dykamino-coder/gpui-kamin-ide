import { STREAM_STUB_TTL_MS, appendStreamingText, type StreamingTextDelta } from '@kamin/bridge-client/transcript'
import type { PtySession } from '../types/pty'
import { onSocketWritable } from '../utils/socket-writes'
import { trySendToClient, WS_SEND_MAX_BUFFER } from './session-io'
import { declineWords, type Origin } from './interrupted-preview'

interface LiveEntry {
  type?: string
  isSidechain?: boolean
  parentUuid?: string | null
  message: { id: string; content: unknown[] }
  __streaming: boolean
}
type Closing = { parts?: string[]; parentUuid?: string | null }
type Cursor = {
  origin?: Origin
  closing?: Closing
  entry: LiveEntry
  last: number
  socket?: PtySession['ws']
  blocked?: PtySession['ws']
  /** Bytes of the last refused snapshot. Deltas only append to it. */
  required?: number
  stop?: () => void
}
const live = new WeakMap<PtySession, Map<string, Cursor>>()

// Resume even when the dropped fragment was the last before a pause.
// A new snapshot, end of stream or replacement socket supersedes this callback.
function sent(session: PtySession, cursor: Cursor, outcome: ReturnType<typeof trySendToClient>) {
  const ws = session.ws
  cursor.socket = outcome === 'sent' ? ws : undefined
  cursor.last = Date.now()
  if (outcome === 'backpressured' && ws && cursor.entry.__streaming) {
    cursor.blocked = ws
    cursor.stop = onSocketWritable(ws, () => {
      if (session.ws !== ws || session.isRestarting || (session.state && session.state !== 'running'))
        return cursor.stop?.()
      if ((ws.bufferedAmount ?? 0) + (cursor.required ?? 0) <= WS_SEND_MAX_BUFFER) snapshot(session, cursor)
    })
  }
}

function snapshot(session: PtySession, cursor: Cursor) {
  cursor.stop?.()
  cursor.stop = undefined
  cursor.blocked = undefined
  cursor.required = undefined
  sent(
    session,
    cursor,
    trySendToClient(session.ws, { type: 'streaming:entry', sessionId: session.id, entry: cursor.entry }, (bytes) => {
      cursor.required = bytes
    }),
  )
}

export function streamEntry<T extends LiveEntry>(session: PtySession, entry: T, defer = false, origin?: Origin) {
  const { id } = entry.message
  let entries = live.get(session)
  if (!entries) live.set(session, (entries = new Map()))
  // A blocked stream already has one listener. A newer full preview
  // replaces its contents without encoding or resubscribing.
  const pending = entries.get(id)
  const reuse = entry.__streaming && pending?.stop && pending.blocked === session.ws
  if (!reuse) forgetStream(session, id)
  const cursor: Cursor = reuse ? pending! : { entry, last: 0 }
  // Two calls sharing an id cannot prove which one owns its text.
  const conflict = pending && pending.origin !== origin
  cursor.origin = entry.type === 'assistant' && !entry.isSidechain ? origin : undefined
  if (conflict) cursor.origin = { reason: 'conflicting-streams' }
  // A replacement may be shorter. The prior size belongs to the old entry.
  if (reuse) cursor.required = undefined
  if (!defer && !reuse) snapshot(session, cursor)
  // The synthesizer mutates its next block before notifying us of a delta.
  cursor.entry = !entry.__streaming
    ? entry
    : {
        ...entry,
        message: {
          ...entry.message,
          content: entry.message.content.map((block) => (typeof block === 'object' && block ? { ...block } : block)),
        },
      }
  // The final frame retires the cursor. Keep its words for the pending
  // disconnect, but never follow a different request that recycled the id.
  if (pending?.closing && pending.origin === cursor.origin && !conflict) {
    cursor.closing = pending.closing
    rememberWords(cursor.closing, cursor.entry)
  } else cursor.closing = undefined
  if (!entry.__streaming) return
  // Every active block needs a base for its deltas until the driver ends it.
  entries.set(id, cursor)
}

export function streamDelta(session: PtySession, delta: StreamingTextDelta) {
  const cursor = live.get(session)?.get(delta.msgId)
  if (!cursor || !appendStreamingText(cursor.entry, delta)) return
  if (cursor.closing && delta.kind === 'text') rememberWords(cursor.closing, cursor.entry)
  if (cursor.stop && cursor.blocked === session.ws) return
  const block = cursor.entry.message.content[delta.blockIdx] as Record<string, string>
  const offset = block[delta.kind]!.length - delta.appendText.length
  if (!cursor.socket || cursor.socket !== session.ws || Date.now() - cursor.last >= STREAM_STUB_TTL_MS)
    return snapshot(session, cursor)
  sent(
    session,
    cursor,
    trySendToClient(session.ws, { type: 'streaming:delta', sessionId: session.id, ...delta, offset }),
  )
}

/** The answer of the main conversation that is being written now. */
export function writtenAnswer(session: PtySession): string | undefined {
  let id: string | undefined
  for (const { entry } of live.get(session)?.values() ?? [])
    if (entry.__streaming && entry.type === 'assistant' && !entry.isSidechain) id = entry.message.id
  return id
}

export function replayStreams(session: PtySession) {
  for (const cursor of live.get(session)?.values() ?? []) snapshot(session, cursor)
}

export function forgetStream(session: PtySession, id: string) {
  const entries = live.get(session)
  entries?.get(id)?.stop?.()
  entries?.delete(id)
}

/** Engines publishing only whole previews retire them with the durable step. */
export function previewStream(
  session: PtySession,
  entry: { message?: { id?: string; content?: unknown }; __streaming: true },
) {
  const id = entry.message?.id
  const content = entry.message?.content
  if (!id || !Array.isArray(content)) return
  streamEntry(session, { ...entry, message: { ...entry.message, id, content } })
  return () => forgetStream(session, id)
}

// A declined request still belongs to the native stream. It must not
// leave a second notice on a turn that is already closed.
export function hasNativeStream(session: PtySession): boolean {
  if (session.streamingProxy) return true
  for (const stream of live.get(session)?.values() ?? []) if (stream.origin) return true
  return false
}

export function holdInterruptedWords(session: PtySession) {
  const streams = live.get(session)
  if (!streams?.size) return session.streamingProxy && declineWords(session.id, 'no-live-stream')
  if (streams.size !== 1) {
    if (hasNativeStream(session)) return declineWords(session.id, 'multiple-streams')
    return
  }
  const cursor = streams.values().next().value!
  const { entry, origin } = cursor
  if (!origin || entry.isSidechain) return session.streamingProxy && declineWords(session.id, 'unbound-stream')
  if ('reason' in origin) return declineWords(session.id, origin.reason)
  const id = entry.message.id
  const closing: Closing = (cursor.closing ??= {})
  rememberWords(closing, entry)
  return () => {
    if (!closing.parts) return declineWords(session.id, 'preview-too-long')
    const text = closing.parts.join('')
    if (!text.trim()) return declineWords(session.id, 'no-text')
    return { ...origin, streamParent: closing.parentUuid, id, text, engine: session.engine }
  }
}

// Only while closing, retain the immutable strings of the last complete
// state that fits. A larger delta or final snapshot cannot erase it.
function rememberWords(closing: Closing, entry: LiveEntry) {
  const parts: string[] = []
  let length = 0
  for (const value of entry.message.content) {
    const block = value as { type?: string; text?: unknown }
    if (block?.type === 'text' && typeof block.text === 'string') {
      length += block.text.length
      if (length > 128 * 1024) return
      parts.push(block.text)
    }
  }
  closing.parts = parts
  closing.parentUuid = entry.parentUuid
}
