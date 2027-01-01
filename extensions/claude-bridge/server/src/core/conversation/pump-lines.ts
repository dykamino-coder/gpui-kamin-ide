// Reading the complete lines of a native transcript for its copy (segment-pump.ts).

import fs from 'node:fs'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { anchorOf, type LineAnchor } from './pump-anchor'
import type { PumpPosition, SegmentPumpOptions } from './pump-options'
import type { PumpParents } from './pump-parents'
import { KEEP_RAW_BYTES, type SkippedLines, type SkippedLine } from './skipped-lines'
import { errorText } from '@kamin/bridge-contracts/error-text'

const READ_CHUNK = 64 * 1024
/** Entries appended to the log per batch (source bytes). */
const BATCH_BYTES = 4 * 1024 * 1024
const NEWLINE = 0x0a

export interface LineBatch {
  entries: JsonlEntry[]
  skipped: SkippedLine[]
  /** Where the batch ends in the file. */
  end: number
  /** The last line read; none when it was too long to be held. */
  last?: { from: number; to: number }
}

/** The line being read, held until its end comes. Of a line longer than
 *  `limit` only the head is held. */
class HeldLine {
  private parts: Buffer[] = []
  private bytes = 0

  constructor(private readonly limit: number) {}

  add(piece: Buffer): void {
    if (this.bytes > this.limit) return
    this.parts.push(Buffer.from(piece))
    this.bytes += piece.length
    if (this.bytes > this.limit) this.parts = [Buffer.concat(this.parts, Math.min(KEEP_RAW_BYTES, this.bytes))]
  }

  end(piece: Buffer): { bytes: Buffer; tooLong: boolean } {
    const tooLong = this.bytes + piece.length > this.limit
    if (tooLong) this.add(piece)
    const { parts } = this
    this.parts = []
    this.bytes = 0
    if (tooLong) return { bytes: parts[0]!, tooLong }
    return { bytes: parts.length ? Buffer.concat([...parts, piece]) : piece, tooLong }
  }
}

/** The complete lines of [from, to), parsed, in batches. The last batch can be empty. */
export function* lineBatches(
  fd: number,
  file: string,
  from: number,
  to: number,
  maxLine: number,
): Generator<LineBatch> {
  const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK, to - from))
  const held = new HeldLine(maxLine)
  let start = from
  let batchStart = from
  let batch: LineBatch = { entries: [], skipped: [], end: from }
  const take = ({ bytes, tooLong }: { bytes: Buffer; tooLong: boolean }, end: number) => {
    const line = { from: start, to: end }
    const skip = (reason: string) =>
      batch.skipped.push({ file, ...line, reason, raw: Buffer.from(bytes.subarray(0, KEEP_RAW_BYTES)) })
    batch.end = end
    batch.last = tooLong ? undefined : line
    start = end
    if (tooLong) return skip(`line exceeds ${maxLine} bytes`)
    const text = bytes.toString('utf8')
    if (!text.trim()) return
    try {
      batch.entries.push(JSON.parse(text) as JsonlEntry)
    } catch (error) {
      skip(errorText(error))
    }
  }
  for (let pos = from; pos < to;) {
    const n = readFully(fd, buf, pos, Math.min(buf.length, to - pos))
    let lineStart = 0
    for (let i = buf.indexOf(NEWLINE, 0); i >= 0 && i < n; i = buf.indexOf(NEWLINE, i + 1)) {
      take(held.end(buf.subarray(lineStart, i)), pos + i + 1)
      lineStart = i + 1
      if (start - batchStart >= BATCH_BYTES) {
        yield batch
        batchStart = start
        batch = { ...batch, entries: [], skipped: [] }
      }
    }
    if (lineStart < n) held.add(buf.subarray(lineStart, n))
    pos += n
  }
  yield batch
}

/** Offset of the first newline in [from, to), read forwards; -1 if none. */
export function firstNewline(fd: number, from: number, to: number): number {
  const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK, Math.max(1, to - from)))
  for (let lo = from; lo < to;) {
    const n = readFully(fd, buf, lo, Math.min(buf.length, to - lo))
    const nl = buf.subarray(0, n).indexOf(NEWLINE)
    if (nl >= 0) return lo + nl
    lo += n
  }
  return -1
}

/** Offset of the last newline in [from, to), read backwards; -1 if none. */
export function lastNewline(fd: number, from: number, to: number): number {
  if (from >= to) return -1
  const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK, to - from))
  for (let hi = to; hi > from;) {
    const lo = Math.max(from, hi - buf.length)
    const n = readFully(fd, buf, lo, hi - lo)
    const nl = buf.subarray(0, n).lastIndexOf(NEWLINE)
    if (nl >= 0) return lo + nl
    hi = lo
  }
  return -1
}

export function anchorAt(fd: number, { from, to }: { from: number; to: number }): LineAnchor {
  const line = Buffer.allocUnsafe(to - from)
  readFully(fd, line, from, line.length)
  return anchorOf(line)
}

function readFully(fd: number, buf: Buffer, position: number, length: number): number {
  let read = 0
  while (read < length) {
    const n = fs.readSync(fd, buf, read, length - read, position + read)
    if (n === 0) throw new Error('Native transcript shrank while it was copied')
    read += n
  }
  return read
}

/** A longer line is skipped instead of buffered. */
const MAX_LINE_BYTES = 64 * 1024 * 1024

/** Publish a position only after the corresponding shared rows and skipped
 * lines have both been committed. A paused ancestry search keeps its cursor. */
export function* copyBatches(
  fd: number,
  file: string,
  from: number,
  to: number,
  options: SegmentPumpOptions,
  omitted: SkippedLines,
  parents: PumpParents,
  limited: boolean,
): Generator<PumpPosition> {
  const { log, maxLineBytes = MAX_LINE_BYTES, onCopiedRange } = options
  for (const { entries, skipped, end, last } of lineBatches(fd, file, from, to, maxLineBytes)) {
    // The skipped lines are kept before the position moves past them.
    omitted.keep(skipped)
    if (entries.length > 0) {
      const before = log.size()
      log.append(entries, false, parents.lookup(fd, end, limited), options.joinFor)
      const after = log.size()
      if (after > before) onCopiedRange?.({ from: before, to: after })
    }
    const position = { file, pos: end, ...(last && { tail: anchorAt(fd, last) }) }
    parents.clear()
    omitted.committed()
    yield position
  }
}
