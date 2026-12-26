import { sendFrameNow } from './session-wire'
import { canResume, fingerprintTranscript, isRecordBoundary, recordUuidMatches } from './jsonl-fingerprint'
import { getSession } from './session-manager'
import type { SocketContext, SocketMessage } from './session-ws-context'
export async function handleJsonlSyncRequest(
  ctx: SocketContext,
  msg: SocketMessage<'jsonl:sync-request'>,
): Promise<void> {
  if (!ctx.authenticatedSessionId) {
    ctx.sendError(ctx.ws, 'Not authenticated')
    return
  }
  const syncSession = getSession(ctx.authenticatedSessionId)
  const watcher = syncSession?.jsonlWatcher
  const syncPath = watcher?.getFilePath()
  // `streamFrom` is optional on the interface (older watcher shapes),
  // so a watcher without it can only serve a full replay.
  if (!watcher?.streamFrom || !syncPath) {
    sendFrameNow(ctx.ws, { type: 'jsonl:sync-reset', reason: 'no-transcript' })
    return
  }
  const fp = await fingerprintTranscript(syncPath)
  const { sinceHead, sincePos, lastPos, lastUuid } = msg as unknown as {
    sinceHead?: string
    sincePos?: number
    lastPos?: number
    lastUuid?: string
  }
  // Two independent gates. The fingerprint catches a rewritten file; the
  // boundary check catches a repaired one, where the head survives but
  // every offset after the edit has shifted (see isRecordBoundary).
  const atBoundary = sincePos === undefined ? false : await isRecordBoundary(syncPath, sincePos)
  const sameRecord = await recordUuidMatches(syncPath, lastPos, lastUuid)
  if (!canResume(fp, sinceHead, sincePos) || !atBoundary || !sameRecord) {
    // Rewritten (compaction), truncated, or the client has nothing —
    // it must drop its mirror and take a full replay.
    sendFrameNow(ctx.ws, { type: 'jsonl:sync-reset', head: fp?.head, size: fp?.size })
    return
  }
  // Echo the offset we are resuming FROM: without it the client cannot
  // tell a topped-up stream from one that silently skipped a gap.
  sendFrameNow(ctx.ws, { type: 'jsonl:sync-begin', from: sincePos, head: fp?.head, size: fp?.size })
  const endPos = await watcher.streamFrom(sincePos!, () => ctx.ws.readyState === ctx.ws.OPEN)
  sendFrameNow(ctx.ws, { type: 'jsonl:sync-end', head: fp?.head, size: endPos })
  return
}
export async function handleJsonlSubagentSelect(
  ctx: SocketContext,
  msg: SocketMessage<'jsonl:subagent-select'>,
): Promise<void> {
  if (!ctx.authenticatedSessionId) return
  const selecting = getSession(ctx.authenticatedSessionId)
  if (!selecting) return
  selecting.subagentSelection = msg.agentId
  selecting.jsonlWatcher?.selectSubagent?.(msg.agentId)
  return
}
