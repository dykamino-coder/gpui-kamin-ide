import type { Tagged } from './jsonl-replay'
import { promptProjection } from './attachment-rows'
import { sendFrameNow } from './session-wire'
import { isTranscriptRecord } from '../../shared/jsonl-record'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { readJsonlLines } from './jsonl-lines'
import { readChatPage } from './jsonl-page'
import { sendActionError } from './session-error'
import { getSession } from './session-manager'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { warnLog } from '../logging'
import { errorText } from '@kamin/bridge-contracts/error-text'

const NO_PAGE = { records: [], nextPos: 0, bytesRead: 0 }

export async function handleJsonlSegmentRequest(
  ctx: SocketContext,
  msg: SocketMessage<'jsonl:segment-request'>,
): Promise<void> {
  const shown = ctx.storedTranscript
  const running = () => (ctx.authenticatedSessionId ? getSession(ctx.authenticatedSessionId) : undefined)
  if (!ctx.authenticatedSessionId && !shown) {
    ctx.sendError(ctx.ws, 'Not authenticated')
    return
  }
  const session = running()
  const displayPrompt = promptProjection(shown ? shown.root : (session?.conversation?.dir ?? session?.settingsDir))
  /** The chat may start, wake or switch during a read: the reader is asked for anew. */
  const reader = () => (ctx.storedTranscript ? ctx.storedTranscript.reader() : running()?.jsonlWatcher)
  const { fromTs, toTs } = msg // WsMsgJsonlSegmentRequest — already narrowed
  if (msg.paged) {
    if (msg.beforePos !== undefined && (!Number.isSafeInteger(msg.beforePos) || msg.beforePos < 0)) {
      sendActionError(ctx.ws, 'Invalid history cursor')
      return
    }
    const { beforePos } = msg
    /** Every request is answered: the page asks again instead of waiting for what does not come. */
    const unavailable = () => {
      if (ctx.ws.readyState !== ctx.ws.OPEN) return
      if (beforePos === undefined) return sendActionError(ctx.ws, 'History page unavailable')
      sendFrameNow(ctx.ws, { type: 'jsonl:segment-response', fromTs, toTs, ...NO_PAGE, unavailable: true, beforePos })
    }
    const watcher = reader()
    const file = watcher?.getFilePath()
    try {
      const range = fromTs || toTs ? await watcher?.segmentRange?.(fromTs, toTs) : { lower: 0, upper: Infinity }
      const page =
        file && range
          ? await readChatPage(file, Math.min(beforePos ?? Infinity, range.upper), range.lower, {
              left: watcher?.leftRanges?.(),
              wanted: () => ctx.ws.readyState === ctx.ws.OPEN,
            })
          : { ...NO_PAGE, records: [], ...(!file && beforePos ? { unavailable: true } : {}) }
      // The positions are those of this file: another one (a compaction, a switch) has its own.
      if (reader()?.getFilePath() !== file) return unavailable()
      // The file cursor stays in raw log bytes. Restored messages can be much
      // larger than their receipts, so return the newest suffix that fits.
      let bytes = 0
      for (let i = page.records.length - 1; i >= 0; i--) {
        const row = page.records[i]! as Tagged
        const restored = displayPrompt(row)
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
          ...(beforePos === undefined ? {} : { beforePos }),
        })
    } catch (error) {
      warnLog('History page not read', { error: errorText(error) })
      unavailable()
    }
    return
  }
  const segPath = reader()?.getFilePath()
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
        const restored = displayPrompt(r)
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
