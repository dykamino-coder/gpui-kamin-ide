import { fileVersion } from '../mcp/tools/file-versions'
// File identity and change time also catch same-size replacements that preserve
// mtime. Explicit invalidation still covers Bridge writes on coarse filesystems.
import { MAX_READ_BYTES } from '../mcp/tools/fs-shared'
import { readVirtualFile, readSnapshot, sameRevision, type Revision } from '../../bounded-file'
export { sameRevision } from '../../bounded-file'
import fs from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { decodeText, detectEncoding, looksBinary, type TextEncoding } from '../mcp/tools/text-codec'

const CACHE_CAP = 1024
// The budget for all entries, the same as in CLI 2.1.208.
const CACHE_BYTES_BUDGET = 16 * 1024 * 1024
// A larger file is not worth keeping: one entry would push out half of the cache,
// and large files are rarely read again.
export const MAX_CACHEABLE_FILE_BYTES = 2 * 1024 * 1024
// The stream threshold measures file bytes. LRU accounting uses decoded
// UTF-16 bytes, up to twice the input for ASCII. Keep both bounds explicit.
const MAX_DECODED_BYTES = 2 * MAX_CACHEABLE_FILE_BYTES

/** File text without its BOM, plus what is needed to write it back unchanged. */
export interface CachedText {
  version?: string
  /** Decoded text; empty for a binary file. */
  content: string
  encoding: TextEncoding
  binary: boolean
  /** Last successful numbered range. Included in the same byte budget. */
  readonly range?: Readonly<CachedRange>
}

interface CachedRange {
  complete?: boolean
  offset: number
  limit: number
  showTotal: boolean
  text: string
}

// Index the last page of each large file. Positions are absolute, including any BOM.
export interface LinePosition { line: number; byte: number }
export interface StreamPage {
  start: LinePosition
  next: LinePosition
  encoding: TextEncoding
  total?: number
}

const streamPages = new Map<string, { stat: Revision; page: StreamPage }>()

// Share one read-ahead fragment across the entire client. Decode from the
// already fetched buffer so we never retain its 1 MiB backing allocation.
let tail: { path: string; text: string } | undefined

export function streamTail(path: string, stat: Stats): { line: number; text: string } | undefined {
  if (tail?.path !== path) return
  const page = lastStreamPage(path, stat)
  if (page) return { line: page.next.line, text: tail.text }
  tail = undefined
}

export function lastStreamPage(path: string, stat: Stats): StreamPage | undefined {
  const entry = streamPages.get(path)
  if (!entry) return
  if (sameRevision(entry.stat, stat)) return entry.page
  streamPages.delete(path)
}

export function rememberStreamPage(path: string, stat: Stats, page: StreamPage, remaining?: Buffer): void {
  tail = undefined
  if (remaining?.length) {
    const codec = page.encoding.startsWith('utf16') ? 'utf16le' : 'utf8'
    tail = { path, text: remaining.toString(codec, 0, 32 * 1024) }
  }
  streamPages.delete(path)
  if (streamPages.size >= 64) streamPages.delete(streamPages.keys().next().value!)
  streamPages.set(path, { stat, page })
}

interface CachedFile extends CachedText, Revision {
  range?: CachedRange
  rendered: boolean
  /** The UTF-16 length × 2 ≈ bytes on the heap: a cheap estimate without a Buffer. */
  bytes: number
}

const pending = new Map<string, { stat: Revision; rendered: boolean; read: Promise<CachedText> }>()
const cache = new Map<string, CachedFile>()
let cacheBytes = 0

function evictOldest(): void {
  const oldest = cache.keys().next().value
  if (oldest === undefined) return
  dropCached(oldest)
}

export type ReadBytes = (file: string, stat: Stats) => Promise<Buffer>

/** Read a text file in its own encoding, returning a cached copy if the path's
 *  mtime and size haven't changed since the previous read. `stat` saves a
 *  second stat when the caller already has one. */
export async function readTextCached(filePath: string, stat?: Stats, readBytes?: ReadBytes): Promise<CachedText> {
  stat ??= await fs.stat(filePath)
  if (!stat.isFile()) throw new Error(`Not a file: ${filePath}`)

  // Linux kernel files can report zero or a fixed page size and change
  // without a new mtime. Read them to a bounded EOF and never cache them.
  if (!readBytes && process.platform === 'linux' && /^\/(proc|sys)\//.test(filePath)) {
    return loadText(filePath, stat, { readBytes: file => readVirtualFile(file, MAX_READ_BYTES) })
  }
  return cachedRead(filePath, stat, { readBytes })
}

// Rendered notebooks share the LRU budget with plain files. Retain only the
// returned text, never the parsed JSON graph or large embedded media.
export async function readNotebookCached(file: string, stat: Stats, render: SourceRender): Promise<CachedText> {
  return cachedRead(file, stat, { render })
}

type SourceRender = () => Promise<{ text: string; version: string }>
type Source = { render: SourceRender } | { readBytes?: ReadBytes }

async function cachedRead(filePath: string, stat: Stats, source: Source): Promise<CachedText> {
  const rendered = 'render' in source
  const cached = cache.get(filePath)
  if (cached && cached.rendered === rendered && sameRevision(cached, stat)) {
    // LRU touch — re-insert moves to the end of the iteration order.
    cache.delete(filePath)
    cache.set(filePath, cached)
    return cached
  }

  const active = pending.get(filePath)
  if (active && active.rendered === rendered && sameRevision(active.stat, stat)) return active.read

  // An invalidated or superseded read can satisfy its original caller,
  // but only the current reader may populate the cache.
  const read = loadText(filePath, stat, source)
  pending.set(filePath, { stat, rendered, read })
  try {
    const entry = await read
    if (pending.get(filePath)?.read === read) remember(filePath, entry)
    return entry
  } finally {
    if (pending.get(filePath)?.read === read) pending.delete(filePath)
  }
}

async function loadText(filePath: string, stat: Stats, source: Source): Promise<CachedFile> {
  let binary = false
  let text = ''
  let encoding: TextEncoding = 'utf8'
  let version: string | undefined
  if ('render' in source) ({ text, version } = await source.render())
  else {
    const raw = await (source.readBytes ? source.readBytes(filePath, stat) : readSnapshot(filePath, stat))
    version = fileVersion(raw)
    binary = looksBinary(raw, detectEncoding(raw))
    if (!binary) ({ text, encoding } = decodeText(raw))
  }
  return {
    rendered: 'render' in source,
    content: text,
    version,
    encoding,
    binary,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    ino: stat.ino,
    dev: stat.dev,
    size: stat.size,
    bytes: text.length * 2,
  }
}

function remember(filePath: string, entry: CachedFile): void {
  dropCached(filePath)
  if (!entry.rendered && entry.size > MAX_CACHEABLE_FILE_BYTES) return
  if (entry.bytes > (entry.rendered ? MAX_CACHEABLE_FILE_BYTES : MAX_DECODED_BYTES)) return
  // Drop entries until it fits, by the number of entries AND by bytes.
  while (cache.size >= CACHE_CAP || (cache.size > 0 && cacheBytes + entry.bytes > CACHE_BYTES_BUDGET)) {
    evictOldest()
  }
  cache.set(filePath, entry)
  cacheBytes += entry.bytes
}

// Keep one rendered range only when there is room, without displacing source text.
export function rememberRange(filePath: string, file: CachedText, range: CachedRange): void {
  const entry = cache.get(filePath)
  if (!entry || entry !== file) return
  const delta = 2 * (range.text.length - (entry.range?.text.length ?? 0))
  if (cacheBytes + delta > CACHE_BYTES_BUDGET || entry.bytes + delta > MAX_DECODED_BYTES) return
  entry.range = range
  entry.bytes += delta
  cacheBytes += delta
}

/** Drop an entry — call after Write/Edit so the next Read re-fetches even
 *  if mtime resolution is too coarse to detect a same-millisecond rewrite. */
export function invalidateFileCache(filePath: string): void {
  if (tail?.path === filePath) tail = undefined
  streamPages.delete(filePath)
  pending.delete(filePath)
  dropCached(filePath)
}

function dropCached(filePath: string): void {
  const e = cache.get(filePath)
  if (e) cacheBytes -= e.bytes
  cache.delete(filePath)
}

/** Drop all entries. Reserved for tests / memory pressure responses. */
export function clearFileCache(): void {
  tail = undefined
  streamPages.clear()
  pending.clear()
  cache.clear()
  cacheBytes = 0
}
