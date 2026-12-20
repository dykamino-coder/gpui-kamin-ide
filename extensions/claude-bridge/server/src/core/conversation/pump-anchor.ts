// Where a segment pump stands in a native transcript that may have been
// rewritten under it.
//
// The pump keeps a byte offset into the native file. Rewriters change the bytes
// before that offset. One example is the resume-time tail repair
// (pty/jsonl-repair.ts), which drops a torn or synthetic line and re-parents
// the lines after it.
//
// The old offset then lands inside a later line, or past it. The pump used to
// read on from there and lose whole records. Live, that was the first user
// message after a resume: it was in the CLI's journal and missing from the chat.
//
// The anchor is a fingerprint of the last copied line. Before reading on, the
// pump checks that this line still ends at its offset. When it does not, the
// pump finds the line again in the file (nearest to the old offset) and goes on
// after it. If the line is gone, the pump goes on after the last line whose uuid
// the log already holds.

import crypto from 'node:crypto'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

export interface LineAnchor {
  /** Byte length of the line, its newline included. */
  length: number
  /** sha1 of those bytes. */
  hash: string
}

const NEWLINE = 0x0a
const SCAN_CHUNK = 256 * 1024

export function anchorOf(line: Buffer): LineAnchor {
  return { length: line.length, hash: crypto.createHash('sha1').update(line).digest('hex') }
}

function read(fd: number, from: number, length: number, readSync: typeof import('node:fs').readSync): Buffer {
  const buf = Buffer.alloc(length)
  let got = 0
  while (got < length) {
    const n = readSync(fd, buf, got, length - got, from + got)
    if (n === 0) break
    got += n
  }
  return buf.subarray(0, got)
}

/** Whether the pump may read on from `pos`: the copied part still ends with
 *  the anchored line (or, without an anchor, at least at a line end). */
export function anchorHolds(
  fd: number,
  pos: number,
  anchor: LineAnchor | undefined,
  readSync: typeof import('node:fs').readSync,
): boolean {
  if (pos === 0) return true
  if (!anchor) return read(fd, pos - 1, 1, readSync)[0] === NEWLINE
  if (anchor.length > pos) return false
  const bytes = read(fd, pos - anchor.length, anchor.length, readSync)
  return bytes.length === anchor.length && anchorOf(bytes).hash === anchor.hash
}

/** Every complete line of the file up to `size`, with its end offset. */
function* lines(
  fd: number,
  size: number,
  readSync: typeof import('node:fs').readSync,
): Generator<{ bytes: Buffer; end: number }> {
  let carry: Buffer[] = []
  for (let pos = 0; pos < size;) {
    const chunk = read(fd, pos, Math.min(SCAN_CHUNK, size - pos), readSync)
    if (chunk.length === 0) return
    let start = 0
    for (let i = chunk.indexOf(NEWLINE); i >= 0; i = chunk.indexOf(NEWLINE, i + 1)) {
      const piece = chunk.subarray(start, i + 1)
      const bytes = carry.length ? Buffer.concat([...carry, piece]) : piece
      carry = []
      yield { bytes, end: pos + i + 1 }
      start = i + 1
    }
    if (start < chunk.length) carry.push(Buffer.from(chunk.subarray(start)))
    pos += chunk.length
  }
}

/** The offset to read on from after a rewrite, or 0 to copy the file again
 *  (the log drops records it already holds by uuid). */
export function relocate(
  fd: number,
  size: number,
  oldPos: number,
  anchor: LineAnchor | undefined,
  logHas: (uuid: string) => boolean,
  readSync: typeof import('node:fs').readSync,
): number {
  let best = -1
  let lastHeld = 0
  for (const { bytes, end } of lines(fd, size, readSync)) {
    if (anchor && bytes.length === anchor.length && anchorOf(bytes).hash === anchor.hash) {
      if (best < 0 || Math.abs(end - oldPos) <= Math.abs(best - oldPos)) best = end
    }
    if (!anchor || best < 0) {
      const uuid = uuidOf(bytes)
      if (uuid && logHas(uuid)) lastHeld = end
    }
  }
  return best >= 0 ? best : lastHeld
}

function uuidOf(bytes: Buffer): string | undefined {
  // Cheap pre-check: most lines of a long transcript are already held.
  if (!bytes.includes('"uuid"')) return undefined
  try {
    const uuid = (JSON.parse(bytes.toString('utf8')) as JsonlEntry & { uuid?: unknown }).uuid
    return typeof uuid === 'string' ? uuid : undefined
  } catch {
    return undefined
  }
}
