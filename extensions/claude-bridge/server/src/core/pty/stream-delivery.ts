import { STREAM_STUB_TTL_MS, appendStreamingText, type StreamingTextDelta } from '@kamin/bridge-client/transcript'
import type { PtySession } from '../types/pty'
import { sizeIfPresent } from '../utils/file-state'
import { onSocketWritable } from '../utils/socket-writes'
import { trySendToClient, WS_SEND_MAX_BUFFER } from './session-io'

interface LiveEntry {
  sessionId?: string
  type?: string
  isSidechain?: boolean
  parentUuid?: string | null
  message: { id: string; content: unknown[] }
  __streaming: boolean
}
type Cursor = {
  entry: LiveEntry
  step?: number
  start?: { file: string; bytes: number }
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

export function streamEntry<T extends LiveEntry>(session: PtySession, entry: T, defer = false) {
  const { id } = entry.message
  let entries = live.get(session)
  if (!entries) live.set(session, (entries = new Map()))
  // A blocked stream already has one listener. A newer full preview
  // replaces its contents without encoding or resubscribing.
  const pending = entries.get(id)
  const reuse = entry.__streaming && pending?.stop && pending.blocked === session.ws
  if (!reuse) forgetStream(session, id)
  const cursor: Cursor = reuse ? pending! : { entry, last: 0 }
  // Remember the first snapshot's boundary across later snapshots. Resolve
  // its prompt only if the chat actually stops, never on the delta path.
  if (entry.__streaming && !reuse && !entry.parentUuid) {
    if (pending) cursor.start = pending.start
    else {
      try {
        const file = session.jsonlWatcher?.getFilePath?.()
        const bytes = file && sizeIfPresent(file)
        if (file && typeof bytes === 'number') cursor.start = { file, bytes }
      } catch {
        // A log being replaced cannot identify a turn reliably.
      }
    }
  }
  // A replacement may be shorter. The prior size belongs to the old entry.
  if (reuse) cursor.required = undefined
  if (!defer && !reuse) snapshot(session, cursor)
  if (!entry.__streaming) return
  // The synthesizer mutates its next block before notifying us of a delta.
  cursor.entry = {
    ...entry,
    message: {
      ...entry.message,
      content: entry.message.content.map((block) => (typeof block === 'object' && block ? { ...block } : block)),
    },
  }
  // Every active block needs a base for its deltas until the driver ends it.
  entries.set(id, cursor)
}

export function streamDelta(session: PtySession, delta: StreamingTextDelta) {
  const cursor = live.get(session)?.get(delta.msgId)
  if (!cursor || !appendStreamingText(cursor.entry, delta)) return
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
  step?: number,
) {
  const id = entry.message?.id
  const content = entry.message?.content
  if (!id || !Array.isArray(content)) return
  streamEntry(session, { ...entry, message: { ...entry.message, id, content } })
  const cursor = live.get(session)?.get(id)
  if (cursor && step !== undefined) cursor.step = step
  return () => forgetStream(session, id)
}

/** Take only the last active main answer. No thinking, tool inputs or results. */
export function activePreview(session: PtySession) {
  const entries = live.get(session)
  if (!entries) return
  for (const { entry, step, start } of [...entries.values()].reverse()) {
    if (entry.type !== 'assistant' || entry.isSidechain) continue
    const text = entry.message.content
      .map((value) => {
        const block = value as { type?: string; text?: unknown }
        return block?.type === 'text' && typeof block.text === 'string' ? block.text : ''
      })
      .join('')
    if (text.trim())
      return { id: entry.message.id, text, parent: entry.parentUuid, step, start, nativeId: entry.sessionId }
  }
}
