import { isTranscriptRecord } from '../../shared/jsonl-record'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { readJsonlLines } from './jsonl-lines'
import { readHistoryPage } from './jsonl-page'
import { sendActionError } from './session-error'
import { getSession } from './session-manager'
import type { SocketContext, SocketMessage } from './session-ws-context'
export async function handleJsonlSegmentRequest(
  ctx: SocketContext,
  msg: SocketMessage<'jsonl:segment-request'>,
): Promise<void> {
  if (!ctx.authenticatedSessionId) {
    ctx.sendError(ctx.ws, 'Not authenticated')
    return
  }
  const { fromTs, toTs } = msg // WsMsgJsonlSegmentRequest — already narrowed
  if (msg.paged) {
    if (msg.beforePos !== undefined && (!Number.isSafeInteger(msg.beforePos) || msg.beforePos < 0)) {
      sendActionError(ctx.ws, 'Invalid history cursor')
      return
    }
    const sessionId = ctx.authenticatedSessionId
    const watcher = getSession(sessionId)?.jsonlWatcher
    const file = watcher?.getFilePath()
    try {
      const range = fromTs || toTs ? await watcher?.segmentRange?.(fromTs, toTs) : { lower: 0, upper: Infinity }
      const page =
        file && range
          ? await readHistoryPage(file, Math.min(msg.beforePos ?? Infinity, range.upper), range.lower)
          : { records: [], nextPos: 0, bytesRead: 0 }
      // A switch or rewrite invalidates the positions captured above.
      if (
        ctx.authenticatedSessionId !== sessionId ||
        getSession(sessionId)?.jsonlWatcher !== watcher ||
        watcher?.getFilePath() !== file
      )
        return
      if (ctx.ws.readyState === ctx.ws.OPEN)
        ctx.ws.send(
          JSON.stringify({
            type: 'jsonl:segment-response',
            fromTs,
            toTs,
            ...page,
            ...(msg.beforePos === undefined ? {} : { beforePos: msg.beforePos }),
          }),
        )
    } catch {
      if (ctx.ws.readyState === ctx.ws.OPEN) sendActionError(ctx.ws, 'History page unavailable')
    }
    return
  }
  const segPath = getSession(ctx.authenticatedSessionId)?.jsonlWatcher?.getFilePath()
  const records: JsonlEntry[] = []
  let truncated = false
  if (segPath) {
    // Streamed and cancellable: the transcript is never held as one
    // string or line array, the reader yields to the event loop, and
    // the read stops when the requesting socket closes. The response
    // stays one frame by protocol, so its source bytes are capped well
    // under the per-connection send cap; past it the reply says so.
    const abort = new AbortController()
    let bytes = 0
    try {
      for await (const line of readJsonlLines(segPath, { signal: abort.signal })) {
        if (ctx.ws.readyState !== ctx.ws.OPEN) {
          abort.abort()
          break
        }
        let r: JsonlEntry
        try {
          r = JSON.parse(line.text) as JsonlEntry
        } catch {
          continue
        }
        if (!isTranscriptRecord(r)) continue
        const ts = r.timestamp
        if (!ts) continue // ts-less rows can't be placed on the range axis
        if ((r as { subtype?: string }).subtype === 'compact_boundary') continue
        if (fromTs && ts < fromTs) continue
        if (toTs && ts >= toTs) continue
        bytes += line.end - line.start
        if (bytes > ctx.SEGMENT_RESPONSE_MAX_BYTES) {
          truncated = true
          break
        }
        records.push(r)
      }
    } catch {
      /* fall through — empty result tells the client to reset the view */
    }
  }
  if (ctx.ws.readyState !== ctx.ws.OPEN) return
  ctx.ws.send(
    JSON.stringify({
      type: 'jsonl:segment-response',
      fromTs,
      toTs,
      records,
      ...(truncated ? { truncated } : {}),
    }),
  )
  return
}
