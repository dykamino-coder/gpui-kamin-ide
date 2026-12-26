// Sparse line index of a transcript: the byte offset of every STRIDE-th line.
//
// `from_index` and `tail` used to walk the whole file on every call, so paging
// through a 200 MB conversation read it again for each page. The index is built
// once by a newline scan (no JSON parsing) and then only extended over the bytes
// appended since: transcripts grow at the end. A different file (identity), a
// shorter one, or a same-size rewrite starts it over. Memory is one number per
// STRIDE lines; transcript text is never kept.
//
// The offsets are also kept on disk, in the conversation digest next to the
// log (engine/transcript-digest.ts): when it exists, the index starts from it
// and scans only what follows; when it does not, the scan here serves the
// call (the chat tools never write; the server builds the digest as the log
// grows, engine/transcript-digest.ts).

import fs from 'node:fs'
import type fsp from 'node:fs/promises'
import { DIGEST_STRIDE } from '../engine/digest-records'
import { sidecarOf } from '../engine/digest-sidecar'
import { digestOf } from '../engine/transcript-digest'
import { CHUNK_BYTES, MAX_LINE_BYTES, readWindow, type Line } from './line-reader'

export const STRIDE = DIGEST_STRIDE
const SCAN_CHUNK = 1024 * 1024
const CACHE_LIMIT = 256

interface LineIndex {
  identity: string
  /** File size and mtime the index was last brought up to date with. */
  size: number
  mtimeMs: number
  /** Byte just past the last newline seen (a line start). */
  scanned: number
  /** Complete lines before `scanned`. */
  lines: number
  /** offsets[k] = first byte of line k * STRIDE. */
  offsets: number[]
}

const cache = new Map<string, LineIndex>()
type Readers = Set<AbortSignal | undefined>
const pending = new Map<string, { version: string; scan: Promise<LineIndex>; readers: Readers }>()

/** Scans performed and bytes they read — lets tests and the bench prove reuse. */
export const indexStats = { builds: 0, extends: 0, bytesScanned: 0, fromDigest: 0 }

export async function lineIndex(file: string, fh: fsp.FileHandle, signal?: AbortSignal): Promise<LineIndex> {
  const st = await fh.stat()
  signal?.throwIfAborted()
  const identity = `${st.dev}:${st.ino}:${st.birthtimeMs}`
  const cached = cache.get(file)
  let base: LineIndex | undefined = cached
  if (
    base &&
    (base.identity !== identity || st.size < base.size || (st.size === base.size && st.mtimeMs !== base.mtimeMs))
  )
    base = undefined
  if (base && base.size === st.size) {
    cache.delete(file)
    cache.set(file, base)
    return base
  }
  // Callers have independently opened and checked the file. Share only the
  // newline scan for this exact snapshot, never a handle or transcript text.
  const version = `${identity}:${st.size}:${st.mtimeMs}`
  const active = pending.get(file)
  if (active?.version === version) {
    active.readers.add(signal)
    const result = await active.scan
    signal?.throwIfAborted()
    return result
  }
  const readers: Readers = new Set([signal])
  const scan = buildIndex(file, fh, st, identity, base, readers)
  pending.set(file, { version, scan, readers })
  try {
    const idx = await scan
    // An append or replacement may have started a newer scan in the meantime.
    if (pending.get(file)?.scan === scan && idx.size === st.size) {
      cache.delete(file)
      cache.set(file, idx)
      if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
    }
    signal?.throwIfAborted()
    return idx
  } finally {
    if (pending.get(file)?.scan === scan) pending.delete(file)
  }
}

async function buildIndex(
  file: string,
  fh: fsp.FileHandle,
  st: fs.Stats,
  identity: string,
  base: LineIndex | undefined,
  readers: Readers,
): Promise<LineIndex> {
  if (!base) {
    const dg = fs.existsSync(sidecarOf(file)) ? await digestOf(file, undefined, { persist: false }) : null
    if (dg && dg.identity === identity && dg.end <= st.size) {
      indexStats.fromDigest++
      base = { identity, size: dg.end, mtimeMs: 0, scanned: dg.end, lines: dg.lines, offsets: dg.offsets }
    }
  }
  // Extend a copy: a concurrent caller keeps using the published snapshot.
  const idx: LineIndex = base
    ? { ...base, offsets: base.offsets.slice() }
    : { identity, size: 0, mtimeMs: 0, scanned: 0, lines: 0, offsets: [0] }
  if (base) indexStats.extends++
  else indexStats.builds++
  const buf = Buffer.allocUnsafe(Math.min(SCAN_CHUNK, st.size - idx.scanned))
  let pos = idx.scanned
  while (pos < st.size) {
    // The first reader owns the handle. Keep it open until all readers stop.
    if (Array.from(readers).every((s) => s?.aborted)) throw new Error('Index scan cancelled')
    const { bytesRead } = await fh.read(buf, 0, Math.min(SCAN_CHUNK, st.size - pos), pos)
    if (bytesRead === 0) break
    indexStats.bytesScanned += bytesRead
    const chunk = buf.subarray(0, bytesRead)
    for (let nl = chunk.indexOf(10); nl !== -1; nl = chunk.indexOf(10, nl + 1)) {
      idx.lines++
      idx.scanned = pos + nl + 1
      if (idx.lines % STRIDE === 0) idx.offsets.push(idx.scanned)
    }
    pos += bytesRead
  }
  idx.size = pos
  idx.mtimeMs = st.mtimeMs
  return idx
}

/** Physical lines, counting a trailing unterminated fragment. */
export function totalLines(idx: LineIndex): number {
  return idx.lines + (idx.scanned < idx.size ? 1 : 0)
}

// Only seek the byte position. Decoding skipped tool results can allocate
// megabytes for a one-line tail. Count newlines from the nearer index entry.
export async function seekLineStart(
  fh: fsp.FileHandle,
  idx: LineIndex,
  index: number,
  signal?: AbortSignal,
): Promise<number | null> {
  if (index < 0 || index >= totalLines(idx)) return null
  if (index === idx.lines) return idx.scanned
  const k = Math.floor(index / STRIDE)
  const lo = idx.offsets[k]!
  if (index === k * STRIDE) return lo
  const hi = (idx.offsets[k + 1] ?? idx.scanned) - 1 // exclude the final newline
  const forward = index - k * STRIDE
  const backward = Math.min((k + 1) * STRIDE, idx.lines) - index
  const reverse = backward <= forward
  let remaining = reverse ? backward : forward
  const buf = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, hi - lo))
  let pos = reverse ? hi : lo
  while (reverse ? pos > lo : pos < hi) {
    signal?.throwIfAborted()
    const length = Math.min(buf.length, reverse ? pos - lo : hi - pos)
    const start = reverse ? pos - length : pos
    const chunk = await readWindow(fh, buf.subarray(0, length), start)
    if (chunk.length < length) return null
    let nl = reverse ? chunk.lastIndexOf(10) : chunk.indexOf(10)
    while (nl !== -1) {
      if (--remaining === 0) return start + nl + 1
      if (reverse && nl === 0) break
      nl = reverse ? chunk.lastIndexOf(10, nl - 1) : chunk.indexOf(10, nl + 1)
    }
    pos = reverse ? start : pos + length
  }
  return null
}

// Filter from the end, so finding a recent prompt does not decode every
// preceding tool result in the same index block. Only a row spanning chunks
// needs a separate read. Keep the same oversized-line contract as readLines.
export async function tailStart(
  fh: fsp.FileHandle,
  idx: LineIndex,
  n: number,
  matches: (text: string | null) => boolean,
  signal?: AbortSignal,
): Promise<Line | null> {
  let index = totalLines(idx) - 1
  if (index < 0 || n <= 0) return null
  let end = idx.scanned === idx.size ? idx.size - 1 : idx.size
  let pos = end
  const buf = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, pos))
  let first: Line | null = null
  for (;;) {
    signal?.throwIfAborted()
    const length = Math.min(pos, buf.length)
    pos -= length
    const chunk = await readWindow(fh, buf.subarray(0, length), pos)
    if (chunk.length < length) return null
    let limit = length
    for (;;) {
      const nl = limit ? chunk.lastIndexOf(10, limit - 1) : -1
      if (nl < 0 && pos > 0) break
      const start = pos + nl + 1
      let text: string | null = null
      if (end - start <= MAX_LINE_BYTES) {
        if (end <= pos + length) text = chunk.toString('utf8', nl + 1, end - pos)
        else {
          const row = await readWindow(fh, Buffer.allocUnsafe(end - start), start)
          if (row.length !== end - start) return null
          text = row.toString('utf8')
        }
      }
      if (matches(text)) {
        first = { index, start, end, text: null }
        if (--n === 0) return first
      }
      if (nl < 0) return first
      index--
      end = pos + nl
      limit = nl
    }
  }
}

/** Tests: forget every index. */
export function resetLineIndexForTests(): void {
  cache.clear()
  pending.clear()
  indexStats.builds = 0
  indexStats.extends = 0
  indexStats.bytesScanned = 0
  indexStats.fromDigest = 0
}
