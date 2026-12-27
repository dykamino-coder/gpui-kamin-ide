// Search APIs over the file index. Two surfaces:
//
//   findFile(query)      — Quick Open (Ctrl+P). Fuzzy basename match
//                          with simple position-aware scoring.
//   findInFiles(query)   — Find in Files (Ctrl+Shift+F). Straight
//                          substring scan + line snippet. Capped to
//                          200 hits / 5000 files scanned per call.
//
import { closeSync, openSync, readSync } from "node:fs"
import { open } from "node:fs/promises"
import { READ_NOFOLLOW } from "../../../extensions/claude-bridge/packages/host/bounded-file.js"
import { LocalMetadata } from "../../../extensions/claude-bridge/packages/host/local-metadata.js"
import { getIndex, getIndexGeneration, hasWalkedIndex, pendingWalk, type IndexedFile } from "./file-index.js"

const FIND_FILE_MAX = 50
const FIND_TEXT_MAX_HITS = 200
const FIND_TEXT_MAX_FILES = 5000
const KB = 1024
const FIND_TEXT_MAX_KB = 256
const FIND_TEXT_MAX_BYTES = FIND_TEXT_MAX_KB * KB
const SCORE_BASENAME_PREFIX = 1000
const SCORE_BASENAME_CONTAINS = 500
const SCORE_PATH_CONTAINS = 100
const SNIPPET_PREFIX = 40
const SNIPPET_SUFFIX = 80

export interface FindFileHit {
  rel: string
  abs: string
  /** Score; UI sorts descending. */
  score: number
}

export interface FindTextHit {
  rel: string
  abs: string
  line: number
  /** Char offset of the match within the snippet, for highlighting. */
  matchStart: number
  matchEnd: number
  snippet: string
}

export function findFile(query: string): FindFileHit[] {
  const q = query.toLowerCase().trim()
  if (q.length === 0) {
    return getIndex().slice(0, FIND_FILE_MAX).map((f) => ({ rel: f.rel, abs: f.abs, score: 0 }))
  }
  const hits: FindFileHit[] = []
  for (const f of getIndex()) {
    const score = scoreFile(f, q)
    if (score <= 0) continue
    // Upper bound keeps earlier files first on exact ties. Avoid allocating
    // and sorting hundreds of thousands of discarded results per keypress.
    const ahead = (hit: FindFileHit | undefined): boolean => !hit ||
      score > hit.score || (score === hit.score && f.rel.length < hit.rel.length)
    if (hits.length === FIND_FILE_MAX && !ahead(hits[FIND_FILE_MAX - 1])) continue
    let lo = 0
    let hi = hits.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (ahead(hits[mid])) hi = mid
      else lo = mid + 1
    }
    if (hits.length === FIND_FILE_MAX) hits.pop()
    hits.splice(lo, 0, { rel: f.rel, abs: f.abs, score })
  }
  return hits
}

function scoreFile(f: IndexedFile, q: string): number {
  const rel = f.rel.toLowerCase()
  const base = baseOf(rel)
  if (base.startsWith(q)) return SCORE_BASENAME_PREFIX - base.length
  if (base.includes(q)) return SCORE_BASENAME_CONTAINS - base.length
  if (rel.includes(q)) return SCORE_PATH_CONTAINS - rel.length
  return 0
}

function baseOf(rel: string): string {
  const i = rel.lastIndexOf("/")
  return i >= 0 ? rel.slice(i + 1) : rel
}

const READ_BATCH = 8
let findGen = 0

export async function findInFiles(q: string): Promise<FindTextHit[]> {
  return (await textSearch(q)).hits
}

interface SearchReport {
  hits: FindTextHit[]
  indexed: boolean
  pending?: number
  skipped: number
  limit: "none" | "hits" | "files" | "cancelled"
}

export async function textSearch(q: string, expectedWalk?: number): Promise<SearchReport> {
  const report: SearchReport = { hits: [], indexed: hasWalkedIndex(), skipped: 0, limit: "none" }
  const pending = pendingWalk()
  if (expectedWalk !== undefined && (expectedWalk !== getIndexGeneration() || !report.indexed)) {
    return { ...report, limit: "cancelled" }
  }
  if (pending !== undefined) report.pending = pending
  const gen = ++findGen
  if (q.length < 2) return report
  // Invalid UTF-8 can decode to U+FFFD without the literal bytes for that
  // character. Use the original string matcher in that case.
  const needle = Buffer.from(q)
  const canFilter = !q.includes("\uFFFD") && needle.toString() === q
  const workspace = getIndexGeneration()
  const current = (): boolean => gen === findGen && workspace === getIndexGeneration()
  const out = report.hits
  const buffers: Buffer[] = []
  const files = getIndex()
  const first = files[0]
  if (!first) return report
  const io = process.platform === "linux" ? new SearchReader() : undefined
  if (io) await io.enableLocal(first.abs)
  let scanned = 0
  let cursor = 0
  while (cursor < files.length && scanned < FIND_TEXT_MAX_FILES) {
    if (io) await io.beginBatch()
    if (!current()) return { ...report, hits: [], limit: "cancelled" }
    const batch: IndexedFile[] = []
    while (cursor < files.length && batch.length < READ_BATCH && scanned < FIND_TEXT_MAX_FILES) {
      const file = files[cursor++]
      if (!file || file.size > FIND_TEXT_MAX_BYTES) { report.skipped++; continue }
      batch.push(file)
      scanned++
    }
    const lengths = await Promise.all(batch.map(async (file, i) => {
      const buffer = buffers[i] ??= Buffer.allocUnsafe(FIND_TEXT_MAX_BYTES + 1)
      return io?.readLocal(file, buffer) ?? await readBytes(file, buffer, current)
    }))
    if (!current()) return { ...report, hits: [], limit: "cancelled" }
    for (const [i, file] of batch.entries()) {
      const count = lengths[i]
      const buffer = buffers[i]
      if (count === undefined || !buffer) { report.skipped++; continue }
      if (count === 0) continue
      if (canFilter && !buffer.subarray(0, count).includes(needle)) continue
      collectLines(file, buffer.toString("utf8", 0, count), q, out)
      if (out.length >= FIND_TEXT_MAX_HITS) return { ...report, limit: "hits" }
    }
  }
  if (cursor < files.length) report.limit = "files"
  return report
}

// On local Linux, avoid dispatching four thread-pool jobs per file.
// Fall back to bounded async reads for changed files, short reads or slow I/O.
class SearchReader extends LocalMetadata {
  readLocal(file: IndexedFile, buffer: Buffer): number | undefined {
    const start = performance.now()
    if (!this.local || start >= this.until) return undefined
    try {
      const fd = openSync(file.abs, READ_NOFOLLOW)
      try {
        const count = readSync(fd, buffer, 0, file.size + 1, 0)
        if (count === file.size) return count
      } finally {
        closeSync(fd)
      }
    } catch {
      return undefined
    } finally {
      if (performance.now() - start >= 1) this.local = false
    }
    return undefined
  }
}

// The index can be stale. Read at most one byte past the cap, including
// when a file grows between opening and reading or the OS returns short reads.
async function readBytes(file: IndexedFile, buffer: Buffer, current: () => boolean): Promise<number | undefined> {
  try {
    const handle = await open(file.abs, READ_NOFOLLOW)
    try {
      let offset = 0
      while (current() && offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null)
        if (!bytesRead) return offset
        offset += bytesRead
      }
    } finally {
      await handle.close()
    }
  } catch { /* File removed or inaccessible since indexing. */ }
  return undefined
}

function collectLines(file: IndexedFile, text: string, q: string, out: FindTextHit[]): void {
  let line = 1
  let from = 0
  while (from < text.length && out.length < FIND_TEXT_MAX_HITS) {
    const newline = text.indexOf("\n", from)
    const end = newline < 0 ? text.length : newline - Number(text[newline - 1] === "\r")
    const match = text.slice(from, end).indexOf(q)
    if (match >= 0) {
      let start = Math.max(0, match - SNIPPET_PREFIX)
      let stop = Math.min(end, from + match + q.length + SNIPPET_SUFFIX)
      if (start && /[\uDC00-\uDFFF]/.test(text.charAt(from + start))) start--
      if (stop < end && /[\uDC00-\uDFFF]/.test(text.charAt(stop))) stop++
      // Copy the short snippet so it cannot retain the whole source string.
      const snippet = Buffer.from(text.slice(from + start, stop)).toString()
      out.push({ rel: file.rel, abs: file.abs, line, matchStart: match - start,
        matchEnd: match - start + q.length, snippet })
    }
    if (newline < 0) break
    from = newline + 1
    line++
  }
}
