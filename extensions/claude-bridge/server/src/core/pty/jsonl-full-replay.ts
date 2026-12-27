import type { Stats } from 'node:fs'
import fsp from 'node:fs/promises'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { isTranscriptRecord } from '../../shared/jsonl-record'
import { readJsonlLines } from './jsonl-lines'
import { INITIAL_BATCH_DELAY_MS, type ReplayParts } from './jsonl-page-opening'
import {
  RecordIndex,
  REPLAY_BATCH_RECORDS,
  batchBackward,
  batchForward,
  batchSpan,
  loadBatch,
  reserveOrds,
} from './jsonl-replay'
import { sendTailPreview } from './jsonl-tail-preview'
import type { SegmentIndex, SegmentIndexBuilder } from './segment-index-builder'
import { delay } from './transcript-output'
import type { TranscriptRead } from './watched-transcript'

/** The transcript as one forward read left it. */
interface IndexedTranscript {
  records: RecordIndex
  /** Records of each segment, `[from, to)`, oldest first. */
  segments: Array<[number, number]>
  endPos: number
  builder: SegmentIndexBuilder
}

/** Sends the whole transcript to a client that does not page: its newest turns
 *  at once, then every segment. Undefined when the read was cut short. */
export async function replayWhole(
  parts: ReplayParts,
  filePath: string,
  stat: Stats,
  read: TranscriptRead,
): Promise<SegmentIndex | undefined> {
  const { at, output, index } = parts
  const { live, signal } = read
  // Show the newest turns now, instead of after the whole file is indexed.
  // Best-effort: a failure here must not cost the real replay.
  try {
    await sendTailPreview(output, filePath, stat.size, live, signal)
    at.timing('tailPreview.done')
  } catch (err) {
    if (!live()) return undefined
    console.warn('[jsonl] tail preview failed (continuing with full replay)', err)
  }
  if (!live()) return undefined

  const indexed = await indexRecords(parts, filePath, stat.size, read)
  if (!indexed || !live()) return undefined
  // An atomic replacement can happen while the old descriptor is read.
  // Never commit its offset as the cursor of the replacement file.
  const current = await fsp.stat(filePath)
  if (!live()) return undefined
  if (`${current.dev}:${current.ino}` !== at.fileIdentity || current.size < indexed.endPos) {
    parts.rewritten(filePath)
    return undefined
  }
  index.ready(filePath)
  at.timing('index.done', `${String(indexed.records.length)} records`)
  // The tail picks up from where THIS read actually stopped — not from a
  // pre-read stat.size, which raced with concurrent CLI appends.
  at.lastOffset = indexed.endPos
  const segmentIndex = index.install(indexed.builder, indexed.endPos)
  const sent = await sendRecords(parts, filePath, stat.size, indexed, live)
  return sent && live() ? segmentIndex : undefined
}

/** Pass 1 — index. One forward read; each record is parsed once for the
 *  stats hooks (which need file order) and the segment index, and only
 *  its byte range is kept. */
async function indexRecords(
  { index }: ReplayParts,
  filePath: string,
  size: number,
  { live, signal }: TranscriptRead,
): Promise<IndexedTranscript | undefined> {
  const records = new RecordIndex()
  const builder = index.newBuilder()
  const bounds: number[] = []
  let endPos = 0
  for await (const line of readJsonlLines(filePath, { signal, end: size })) {
    let parsed: JsonlEntry
    try {
      parsed = JSON.parse(line.text) as JsonlEntry
    } catch {
      // A torn LAST line stays unconsumed so the tail re-reads it whole;
      // a malformed line in the middle is skipped for good.
      if (line.terminated) endPos = line.end
      continue
    }
    endPos = line.end
    if (!isTranscriptRecord(parsed)) continue
    if (parsed.type === 'system' && (parsed as { subtype?: string }).subtype === 'compact_boundary') {
      bounds.push(records.length)
    }
    records.push(line.start, line.end)
    builder.add(parsed, line.start, line.end)
    if (!live()) return undefined
    // Stats are reset per replay and re-accumulated, so they fold every
    // record. `onUserEntry` is NOT fired for history: it records a NEW
    // user input (a request row + inputCount), and firing it on every
    // replay re-inserted one fresh request row per historical prompt on
    // each resume/reattach — thousands of unawaited DuckDB writes per
    // replay of a large transcript, and an ever-growing requests table.
    index.count(parsed, line.start, line.end, builder.toolCalls)
  }
  const segments: Array<[number, number]> = []
  let from = 0
  for (const bound of bounds) {
    segments.push([from, bound])
    from = bound
  }
  segments.push([from, records.length])
  return { records, segments, endPos, builder }
}

/** Pass 2 — emit, one byte-bounded batch in memory at a time. False when it was cut short. */
async function sendRecords(
  { output, follow }: ReplayParts,
  filePath: string,
  total: number,
  { records, segments }: IndexedTranscript,
  live: () => boolean,
): Promise<boolean> {
  const base = reserveOrds(records.length)
  // Byte-progress of the replay, for the client's "loading history … N%".
  // Records don't overlap, so summing each delivered batch's own byte span
  // is honest monotonic coverage regardless of delivery order.
  let sentBytes = 0
  const emitProgress = (from: number, to: number): void => {
    if (records.length <= REPLAY_BATCH_RECORDS) return // single batch — no bar
    sentBytes = Math.min(total, sentBytes + batchSpan(records, from, to))
    output.status({ status: 'watching', filePath, replayProgress: { sent: sentBytes, total } })
  }
  const emitBatch = async (from: number, to: number): Promise<boolean> => {
    if (!live()) return false
    const batch = await loadBatch(filePath, records, from, to, base)
    if (!live()) return false
    if (!(await output.deliver(batch, true, live))) return false
    emitProgress(from, to)
    await delay(INITIAL_BATCH_DELAY_MS)
    return true
  }
  const emitRange = async ([s, e]: [number, number]): Promise<boolean> => {
    for (let i = s; i < e;) {
      const to = batchForward(records, i, e)
      if (!(await emitBatch(i, to))) return false
      i = to
    }
    return true
  }
  /** Emit a range from its END backwards, newest batch first: the current
   *  segment's own tail is what the user looks at. Out-of-order delivery
   *  is safe by construction — every entry carries `_ord`. */
  const emitRangeFromEnd = async ([s, e]: [number, number]): Promise<boolean> => {
    for (let end = e; end > s;) {
      const from = batchBackward(records, end, s)
      if (!(await emitBatch(from, end))) return false
      end = from
    }
    return true
  }
  // Tail can start as soon as offset is known — emit replay concurrently.
  follow()
  if (!(await emitRangeFromEnd(segments.at(-1)!))) return false // current dialog first
  for (let s = segments.length - 2; s >= 0; s--) {
    if (!(await emitRange(segments[s]!))) return false // older segments, newest → oldest
  }
  return true
}
