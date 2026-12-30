import { STREAM_STUB_TTL_MS, appendStreamingText, type StreamingTextDelta } from '@kamin/bridge-client/transcript'
import type { PtySession } from '../types/pty'
import { previewOrigin, readTurn, type PreviewOrigin } from './preview-origin'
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
  origin?: PreviewOrigin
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

export function streamEntry<T extends LiveEntry>(session: PtySession, entry: T, defer = false, projected?: string) {
  const { id } = entry.message
  let entries = live.get(session)
  if (!entries) live.set(session, (entries = new Map()))
  // A blocked stream already has one listener. A newer full preview
  // replaces its contents without encoding or resubscribing.
  const pending = entries.get(id)
  const reuse = entry.__streaming && pending?.stop && pending.blocked === session.ws
  if (!reuse) forgetStream(session, id)
  const cursor: Cursor = reuse ? pending! : { entry, last: 0 }
  // Even a failed identification is final for this stream. Never rebind a
  // later snapshot of the same answer to the current prompt.
  if (entry.__streaming && !reuse && entry.type === 'assistant' && !entry.isSidechain) {
    cursor.origin = pending ? pending.origin : previewOrigin(session, id, entry.parentUuid, projected)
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
  for (const cursor of live.get(session)?.values() ?? []) {
    // A projected step can linger until its final event. Reattaching a
    // socket after another question must not replay its old words.
    if (cursor.origin) {
      try {
        const { file, question } = cursor.origin
        if (
          file !== session.jsonlWatcher?.getFilePath() ||
          readTurn(file, cursor.entry.message.id)?.question !== question
        )
          continue
      } catch {
        continue
      }
    }
    snapshot(session, cursor)
  }
}

export function forgetStream(session: PtySession, id: string) {
  const entries = live.get(session)
  entries?.get(id)?.stop?.()
  entries?.delete(id)
}

/** Engines publishing only whole previews retire them with the durable step. */
export function previewStream(
  session: PtySession,
  entry: { message?: { id?: string; content?: unknown }; __streaming: true; previewQuestion?: string },
  step?: number,
) {
  const id = entry.message?.id
  const content = entry.message?.content
  if (!id || !Array.isArray(content)) return
  const { previewQuestion, ...snapshot } = entry
  streamEntry(session, { ...snapshot, message: { ...entry.message, id, content } }, false, previewQuestion)
  const cursor = live.get(session)?.get(id)
  if (cursor && step !== undefined) cursor.step = step
  return () => forgetStream(session, id)
}

/** Take only the last active main answer. No thinking, tool inputs or results. */
export function activePreview(session: PtySession) {
  const entries = live.get(session)
  if (!entries) return
  for (const { entry, step, origin } of [...entries.values()].reverse()) {
    if (entry.type !== 'assistant' || entry.isSidechain) continue
    const text = entry.message.content
      .map((value) => {
        const block = value as { type?: string; text?: unknown }
        return block?.type === 'text' && typeof block.text === 'string' ? block.text : ''
      })
      .join('')
    return { id: entry.message.id, text, origin, step, nativeId: entry.sessionId }
  }
}
