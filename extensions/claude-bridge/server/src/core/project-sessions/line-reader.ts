// Bounded streaming access to JSONL transcripts (INC-2026-0072).
//
// Transcripts reach hundreds of megabytes and single lines (a big tool result)
// several megabytes, so nothing here reads a whole file: lines are produced from
// fixed-size positional reads, and a line longer than MAX_LINE_BYTES is reported
// by its byte range without being materialised. The file is opened read-only and,
// where the platform supports it, with O_NOFOLLOW so a symlink swapped in after
// the scope check is refused at open time.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'

export const CHUNK_BYTES = 64 * 1024
const ROWS_PER_TICK = 4096
const SEQUENTIAL_BYTES = 1024 * 1024
export const MAX_LINE_BYTES = 16 * 1024 * 1024

export interface Line {
  /** Physical 0-based line number — the entry index every tool uses. */
  index: number
  /** Byte offset of the first byte of the line. */
  start: number
  /** Byte offset just past the line (excluding the newline). */
  end: number
  /** Decoded text, or null when the line exceeds MAX_LINE_BYTES. */
  text: string | null
}

/** Peak bytes held by any reader in this process — lets tests prove the bound. */
export const readerStats = { peakBufferedBytes: 0 }

const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)

export async function openTranscript(file: string): Promise<fsp.FileHandle> {
  return fsp.open(file, OPEN_FLAGS)
}

/**
 * Yield lines starting at byte `start` (which must be a line start) with index
 * `startIndex`. Read to EOF unless the caller stops iterating.
 * The trailing unterminated fragment is yielded too (a torn write is still text).
 * A filter may reject complete windows or rows. For split rows, decoding
 * is skipped only when every fragment fails the relaxed check.
 * Such rows yield empty text so byte budgets and continuation offsets still advance.
 */
export async function* readLines(
  fh: fsp.FileHandle,
  start = 0,
  startIndex = 0,
  maxLineBytes = MAX_LINE_BYTES,
  signal?: AbortSignal,
  possible?: (fragment: Buffer, split: boolean) => boolean,
): AsyncGenerator<Line> {
  let buf = Buffer.allocUnsafe(CHUNK_BYTES)
  let pos = start
  let index = startIndex
  let lineStart = start
  // Most lines fit in one chunk. Only copy fragments that must outlive the
  // next read into buf, and decode split UTF-8 sequences once per whole line.
  const parts: Buffer[] = []
  // Reuse storage for multi-megabyte tool results across rows. Limit the
  // pool to large fragments so short lines don't retain a full read window.
  const windows: Buffer[] = []
  let used = 0
  const decodeParts = (length: number) =>
    possible && !parts.some((part) => possible(part, true)) ? '' : Buffer.concat(parts, length).toString('utf8')
  for (;;) {
    signal?.throwIfAborted()
    // Amortize file I/O on long scans. Keep short reads and dense streams of
    // tiny rows on small windows so they yield to the event loop frequently.
    if (buf.length === CHUNK_BYTES && pos - start >= SEQUENTIAL_BYTES && index - startIndex < ROWS_PER_TICK) {
      buf = Buffer.allocUnsafe(SEQUENTIAL_BYTES)
    }
    const { bytesRead } = await fh.read(buf, 0, buf.length, pos)
    signal?.throwIfAborted()
    if (bytesRead === 0) break
    const chunk = buf.subarray(0, bytesRead)
    // A rejected window rules out every complete row in it. Split rows still
    // need the other fragments, including an escape at the previous boundary.
    let skipWindow: boolean | undefined
    let from = 0
    let rows = 0
    while (from < bytesRead) {
      const nl = chunk.indexOf(10, from)
      const stop = nl < 0 ? bytesRead : nl
      const end = pos + stop
      const length = end - lineStart
      if (length > maxLineBytes) {
        parts.length = 0
      } else {
        if (length > readerStats.peakBufferedBytes) readerStats.peakBufferedBytes = length
        if (nl < 0) {
          const tail = chunk.subarray(from)
          if (tail.length < SEQUENTIAL_BYTES / 2) parts.push(Buffer.from(tail))
          else {
            const window = (windows[used++] ??= Buffer.allocUnsafe(SEQUENTIAL_BYTES))
            tail.copy(window)
            parts.push(window.subarray(0, tail.length))
          }
        }
      }
      if (nl < 0) break
      let text: string | null = null
      if (length <= maxLineBytes) {
        if (parts.length === 0) {
          if (possible && skipWindow === undefined) skipWindow = !possible(chunk, false)
          text =
            skipWindow || (possible && !possible(chunk.subarray(from, nl), false))
              ? ''
              : chunk.toString('utf8', from, nl)
        } else {
          parts.push(chunk.subarray(from, nl))
          text = decodeParts(length)
          parts.length = 0
        }
      }
      used = 0
      yield { index, start: lineStart, end, text }
      index++
      lineStart = end + 1
      from = nl + 1
      if (++rows === ROWS_PER_TICK) {
        await setImmediate()
        signal?.throwIfAborted()
        rows = 0
      }
    }
    pos += bytesRead
  }
  if (lineStart < pos) {
    const length = pos - lineStart
    const text = length > maxLineBytes ? null : decodeParts(length)
    yield { index, start: lineStart, end: pos, text }
  }
}

/** True when `offset` is 0 or directly follows a newline — a valid cursor. */
export async function isLineStart(fh: fsp.FileHandle, offset: number): Promise<boolean> {
  if (!Number.isSafeInteger(offset) || offset < 0) return false
  if (offset === 0) return true
  const size = (await fh.stat()).size
  if (offset > size) return false
  const b = Buffer.alloc(1)
  const { bytesRead } = await fh.read(b, 0, 1, offset - 1)
  return bytesRead === 1 && b[0] === 10
}

// Positional reads can be short even before EOF. Never decode the unused
// bytes of a scratch buffer or treat a short read as a line boundary.
export async function readWindow(fh: fsp.FileHandle, buf: Buffer, from: number): Promise<Buffer> {
  let filled = 0
  while (filled < buf.length) {
    const { bytesRead } = await fh.read(buf, filled, buf.length - filled, from + filled)
    if (!bytesRead) break
    filled += bytesRead
  }
  return filled === buf.length ? buf : buf.subarray(0, filled)
}

/** Read bytes [from, to) of a file, shrinking `to` back to a UTF-8 boundary so
 *  a chunked huge line never splits a character. Returns the bytes actually used. */
export async function readByteRange(fh: fsp.FileHandle, from: number, to: number, lineEnd: number): Promise<Buffer> {
  const len = Math.max(0, to - from)
  const bytes = await readWindow(fh, Buffer.allocUnsafe(len), from)
  return from + bytes.length < lineEnd ? utf8Prefix(bytes) : bytes
}

function utf8Prefix(b: Buffer): Buffer {
  const length = b.length
  let start = length - 1
  while (start > 0 && (b[start]! & 0xc0) === 0x80) start--
  if (start < 0) return b.subarray(0, length)
  const lead = b[start]!
  const width = lead < 0xc0 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4
  return b.subarray(0, start + width > length ? start : length)
}

/** Continue inside a long line at byte `from`: up to `max` bytes, stopping at the
 *  line's newline when it falls inside the window. Without a newline the slice is
 *  trimmed back to a UTF-8 boundary (unless the file ends there). This lets raw
 *  paging resume mid-line without rescanning the line from its start. */
export async function readLineContinuation(
  fh: fsp.FileHandle,
  from: number,
  max: number,
): Promise<{ bytes: Buffer; lineEnded: boolean }> {
  const bytes = await readWindow(fh, Buffer.allocUnsafe(max), from)
  const nl = bytes.indexOf(10)
  if (nl !== -1) return { bytes: bytes.subarray(0, nl), lineEnded: true }
  if (bytes.length < max) return { bytes, lineEnded: true }
  return { bytes: utf8Prefix(bytes), lineEnded: false }
}

// Read overlapping windows together. The caller can count lines directly
// in the returned prefix without another read of the same bytes.
export async function headTail(fh: fsp.FileHandle, bytes: number) {
  const size = (await fh.stat()).size
  const together = size <= 2 * bytes
  const prefix = await readWindow(fh, Buffer.allocUnsafe(together ? size : bytes), 0)
  const head = prefix.toString('utf8', 0, bytes).split('\n')
  if (size <= bytes) return { head, tail: head, prefix }
  head.pop()
  // Include the preceding byte so a line starting exactly at the cut survives.
  const start = size - bytes - 1
  const last = together ? prefix.subarray(start) : await readWindow(fh, Buffer.allocUnsafe(bytes + 1), start)
  const nl = last.indexOf(10)
  const tail = nl < 0 ? [] : last.toString('utf8', nl + 1).split('\n')
  return { head, tail, prefix }
}
