import type { Tagged } from './jsonl-replay'
import { restoreMessageFileEntry } from './message-file'
import { sendFrameNow } from './session-wire'
import { isTranscriptRecord } from '../../shared/jsonl-record'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { readJsonlLines } from './jsonl-lines'
import { readChatPage } from './jsonl-page'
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
  const shown = ctx.sleepingTranscript
  const session = getSession(ctx.authenticatedSessionId)
  const root = shown ? shown.root : (session?.conversation?.dir ?? session?.settingsDir)
  const watcherOf = (id: string) => (shown ? shown.reader() : getSession(id)?.jsonlWatcher)
  const { fromTs, toTs } = msg // WsMsgJsonlSegmentRequest — already narrowed
  if (msg.paged) {
    if (msg.beforePos !== undefined && (!Number.isSafeInteger(msg.beforePos) || msg.beforePos < 0)) {
      sendActionError(ctx.ws, 'Invalid history cursor')
      return
    }
    const sessionId = ctx.authenticatedSessionId
    const watcher = watcherOf(sessionId)
    const file = watcher?.getFilePath()
    try {
      const range = fromTs || toTs ? await watcher?.segmentRange?.(fromTs, toTs) : { lower: 0, upper: Infinity }
      const page =
        file && range
          ? await readChatPage(file, Math.min(msg.beforePos ?? Infinity, range.upper), range.lower, {
              left: watcher?.leftRanges?.(),
              wanted: () => ctx.ws.readyState === ctx.ws.OPEN,
            })
          : { records: [], nextPos: 0, bytesRead: 0, ...(!file && msg.beforePos ? { unavailable: true } : {}) }
      // A switch or rewrite invalidates the positions captured above.
      if (
        ctx.authenticatedSessionId !== sessionId ||
        watcherOf(sessionId) !== watcher ||
        watcher?.getFilePath() !== file
      )
        return
      // The file cursor stays in raw log bytes. Restored messages can be much
      // larger than their receipts, so return the newest suffix that fits.
      let bytes = 0
      for (let i = page.records.length - 1; i >= 0; i--) {
        const row = page.records[i]! as Tagged
        const restored = restoreMessageFileEntry(row, root)
        const size = restored === row ? row._posEnd! - row._pos! : Buffer.byteLength(JSON.stringify(restored))
        if (bytes + size > ctx.SEGMENT_RESPONSE_MAX_BYTES && i < page.records.length - 1) {
          page.records = page.records.slice(i + 1)
          page.nextPos = (page.records[0] as Tagged)._pos!
          break
        }
        page.records[i] = restored
        bytes += size
      }
      if (ctx.ws.readyState === ctx.ws.OPEN)
        sendFrameNow(ctx.ws, {
          type: 'jsonl:segment-response',
          fromTs,
          toTs,
          ...page,
          ...(msg.beforePos === undefined ? {} : { beforePos: msg.beforePos }),
        })
    } catch {
      if (ctx.ws.readyState === ctx.ws.OPEN) sendActionError(ctx.ws, 'History page unavailable')
    }
    return
  }
  const segPath = watcherOf(ctx.authenticatedSessionId)?.getFilePath()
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
        const restored = restoreMessageFileEntry(r, root)
        bytes += restored === r ? line.end - line.start : Buffer.byteLength(JSON.stringify(restored))
        if (bytes > ctx.SEGMENT_RESPONSE_MAX_BYTES) {
          truncated = true
          break
        }
        records.push(restored)
      }
    } catch {
      /* fall through — empty result tells the client to reset the view */
    }
  }
  if (ctx.ws.readyState !== ctx.ws.OPEN) return
  sendFrameNow(ctx.ws, {
    type: 'jsonl:segment-response',
    fromTs,
    toTs,
    records,
    ...(truncated ? { truncated } : {}),
  })
  return
}
