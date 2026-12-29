import type { Stats } from 'node:fs'
import fsp from 'node:fs/promises'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { isTranscriptRecord } from '../../shared/jsonl-record'
import { fingerprintTranscript } from './jsonl-fingerprint'
import { readJsonlLines } from './jsonl-lines'
import { HISTORY_PAGE_BYTES, readHistoryPage } from './jsonl-page'
import { REPLAY_BATCH_BYTES, REPLAY_BATCH_RECORDS, type Tagged } from './jsonl-replay'
import type { LiveSegmentIndex } from './live-segment-index'
import { noticesBefore } from './restart-notice'
import { delay, type TranscriptOutput } from './transcript-output'
import { holdsPrefix } from './transcript-touch'
import type { WatchedTranscript } from './watched-transcript'

export const INITIAL_BATCH_DELAY_MS = 10

/** What showing a transcript to a client works with. */
export interface ReplayParts {
  at: WatchedTranscript
  output: TranscriptOutput
  index: LiveSegmentIndex
  /** The live tail goes on from `at.lastOffset`. */
  follow: () => void
  /** Another file lies at this path: it is replayed from its start. */
  rewritten: (filePath: string) => void
}

/** Shows a client that pages its history the newest page, or only what its own
 *  copy lacks. True when the file changed meanwhile and must be opened again. */
export async function openPage(
  parts: ReplayParts,
  filePath: string,
  stat: Stats,
  live: () => boolean,
): Promise<boolean> {
  const { at, output, index } = parts
  const cursor = at.history?.cursor ?? at.history?.pageProof
  const incremental = !!at.history?.cursor
  const continued = at.history?.continued
  at.history = { mode: 'paged' }
  const fp = await fingerprintTranscript(filePath)
  if (!live()) return false
  const resume = cursor && (await holdsPrefix(filePath, fp, cursor))
  if (!live()) return false
  at.lastShown = (resume && cursor) || undefined
  if (cursor && !resume && index.started) {
    index.reset()
    index.resetCounters()
  }
  // A detached session needs counters even if delivery stays blocked.
  if (output.writable && !output.writable()) void index.rebuild()
  if (incremental && resume && stat.size - cursor.pos <= HISTORY_PAGE_BYTES) {
    output.startRun(undefined)
    const notices = continued ? [] : await noticesBefore(filePath, cursor.pos)
    if (notices.length && !(await output.deliver(notices, true, live))) return false
    const end = await streamFrom(output, filePath, cursor.pos, live)
    if (!live()) return false
    at.lastOffset = end
  } else {
    const page = await readHistoryPage(filePath, stat.size)
    if (!live()) return false
    const current = await fsp.stat(filePath)
    if (!live()) return false
    if (
      current.dev !== stat.dev ||
      current.ino !== stat.ino ||
      current.size < page.endPos ||
      (current.size === stat.size && current.mtimeMs !== stat.mtimeMs)
    )
      return true
    // A mismatching mirror remains visible until its replacement is ready.
    if ((cursor && !resume) || at.replaceOnPage) output.status({ status: 'watching', filePath, compacted: true })
    at.replaceOnPage = false
    output.startRun(page.nextPos)
    if (!(await output.deliver(page.records, true, live))) return false
    if (!live()) return false
    at.lastOffset = page.endPos
  }
  at.timing('page.delivered')
  at.pagedEnd = fp ? { head: fp.head, pos: at.lastOffset } : null
  output.status({
    status: 'watching',
    filePath,
    replayComplete: true,
    ...(fp ? { fileHead: fp.head, fileSize: fp.size } : {}),
  })
  // Metadata is indexed independently. Older records are requested by
  // byte cursor; they never flood and evict the visible newest window.
  parts.follow()
  void index.rebuild()
  return false
}

/** Stream everything from a byte offset to the end, in the same byte-bounded,
 *  backpressure-aware batches the initial replay uses.
 *
 *  This is the whole point of tagging entries with `_pos`: a client that
 *  mirrors the transcript locally reconnects with "I have up to N bytes" and
 *  gets only the tail, instead of the entire file being re-read, re-sent and
 *  re-parsed on every restart. The caller MUST have verified the file's
 *  fingerprint first — resuming into a rewritten file would splice new records
 *  onto stale ones.
 *
 *  Returns the boundary just past the last DELIVERED record. The live stats
 *  hooks are not fired: this is a client top-up, the session's own replay and
 *  tail already counted these records. */
export async function streamFrom(
  output: Pick<TranscriptOutput, 'deliver'>,
  filePath: string,
  offset: number,
  live: () => boolean,
): Promise<number> {
  let delivered = offset
  let readTo = offset
  let batch: JsonlEntry[] = []
  let batchBytes = 0
  const flush = async (): Promise<boolean> => {
    if (batch.length === 0) return true
    const ok = await output.deliver(batch, true, live)
    batch = []
    batchBytes = 0
    if (!ok) return false
    delivered = readTo
    await delay(INITIAL_BATCH_DELAY_MS)
    return true
  }
  const abort = new AbortController()
  try {
    for await (const line of readJsonlLines(filePath, { start: offset, signal: abort.signal })) {
      if (!live()) {
        abort.abort()
        break
      }
      let parsed: Tagged
      try {
        parsed = JSON.parse(line.text) as Tagged
      } catch {
        if (!line.terminated) break // torn tail — the live tail delivers it
        readTo = line.end
        if (batch.length === 0) delivered = readTo
        continue
      }
      if (!isTranscriptRecord(parsed)) {
        readTo = line.end
        if (batch.length === 0) delivered = readTo
        continue
      }
      parsed._pos = line.start
      parsed._posEnd = line.end
      batch.push(parsed)
      batchBytes += line.end - line.start
      readTo = line.end
      if (batch.length >= REPLAY_BATCH_RECORDS || batchBytes >= REPLAY_BATCH_BYTES) {
        if (!(await flush())) return delivered
      }
    }
    await flush()
  } catch {
    /* aborted or unreadable — report what was delivered */
  }
  return delivered
}
