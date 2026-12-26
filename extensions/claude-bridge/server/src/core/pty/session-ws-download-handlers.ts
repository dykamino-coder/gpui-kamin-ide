import { sendFrameNow } from './session-wire'
import { sendTranscriptDownload } from './download-backpressure'
import { getSession } from './session-manager'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { subagentTranscriptPath } from './subagent-transcript-path'

/** Transcript download chunk size, in bytes. Small enough that each frame
 *  serialises quickly and progress moves visibly; large enough that a 36MB
 *  transcript is ~36 frames rather than thousands. */
const DOWNLOAD_CHUNK_BYTES = 1024 * 1024
/** A quarter of the 16 MiB per-connection cap: a download must not bring the
 *  connection to the point where the session's own frames are DROPPED. */
const DOWNLOAD_DRAIN = { limit: 4 * 1024 * 1024, pollMs: 25, timeoutMs: 60_000 }

export async function handleJsonlDownloadRequest(
  ctx: SocketContext,
  msg: SocketMessage<'jsonl:download-request'>,
): Promise<void> {
  const shown = ctx.storedTranscript
  if (!ctx.authenticatedSessionId && !shown) {
    ctx.sendError(ctx.ws, 'Not authenticated')
    return
  }
  // The client's transfer id goes back on every frame of this answer.
  const transfer =
    typeof msg.transferId === 'string' && msg.transferId.length <= 128 ? { transferId: msg.transferId } : {}
  const dlSession = ctx.authenticatedSessionId ? getSession(ctx.authenticatedSessionId) : undefined
  const reader = shown ? shown.reader() : dlSession?.jsonlWatcher
  if (!reader) {
    sendFrameNow(ctx.ws, {
      type: 'jsonl:download-response',
      ...transfer,
      content: null,
      fileName: null,
      error: 'No active JSONL watcher',
    })
    return
  }
  const mainPath = reader.getFilePath()
  const filePath = msg.agentId
    ? await subagentTranscriptPath(mainPath, msg.agentId, shown ? shown.aliases : dlSession?.conversationAliases)
    : mainPath
  if (!filePath) {
    sendFrameNow(ctx.ws, {
      type: 'jsonl:download-response',
      ...transfer,
      content: null,
      fileName: null,
      error: 'JSONL file not yet discovered',
    })
    return
  }
  // Streamed: the transcript (often 100+ MiB) is never held whole —
  // one bounded chunk is read, decoded and sent at a time, under a
  // lossless drain gate (INC-2026-0019: dropping a chunk the way
  // `sendToClient` does would silently corrupt the file). `total`/`sent`
  // are BYTES of the open file; a short file ends with an error, every
  // frame names its transfer, and one transfer runs per connection.
  await sendTranscriptDownload(ctx.ws, filePath, {
    chunkBytes: DOWNLOAD_CHUNK_BYTES,
    drain: DOWNLOAD_DRAIN,
    ...transfer,
  })
  return
}
