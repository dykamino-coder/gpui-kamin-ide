// Request-driven metadata only. Cache summaries, never transcript text. Line
// counts advance by a bounded byte range and stay null until the cursor catches
// up; a list of hundreds of agents must not read hundreds of whole transcripts.
import type { Stats } from 'node:fs'
import { isMainChatUserEntry } from '@kamin/bridge-contracts/transcript-roles'
import { headTail, openTranscript, readWindow } from './line-reader'
import { engineOf, modelOf, parseEntry, promptText, timestampOf, type Entry } from './render'

export const SUMMARY_BYTES = 128 * 1024
export const COUNT_SLICE_BYTES = 256 * 1024
const CACHE_LIMIT = 512

interface Summary {
  title: string | null
  startedAt: string | null
  lastEntryAt: string | null
  lines: number | null
  /** Latest explicit engine in the bounded sample. Legacy Claude rows have no tag. */
  engine: ReturnType<typeof engineOf> | null
  /** Model of the newest answer in the tail (or head) window. */
  model: string | null
}
interface Cached {
  identity: string
  size: number
  mtimeMs: number
  ctimeMs: number
  offset: number
  newlines: number
  lastByte: number
  summary: Summary
}
const pending = new Map<string, { version: string; read: Promise<Cached> }>()
const cache = new Map<string, Cached>()

function countLines(cursor: Cached, b: Buffer): void {
  for (let i = 0; i < b.length; i++) if (b[i] === 10) cursor.newlines++
  if (b.length) cursor.lastByte = b[b.length - 1]!
  cursor.offset += b.length
}

// Metadata and imported user prompts can precede the first engine tag.
function latestIdentity(entries: Entry[]): Pick<Summary, 'engine' | 'model'> {
  let engine: Summary['engine'] = null
  let model: string | null = null
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    model ??= modelOf(entry)
    if (!engine && (entry.engine !== undefined || i === 0)) engine = engineOf(entry)
    if (engine && model) break
  }
  return { engine, model }
}

export async function summarize(file: string, stat: Stats): Promise<Summary> {
  const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`
  let c = cache.get(file)
  if (
    c &&
    (c.identity !== identity ||
      stat.size < c.size ||
      (stat.size === c.size && (stat.mtimeMs !== c.mtimeMs || stat.ctimeMs !== c.ctimeMs)))
  )
    c = undefined
  if (c && c.size === stat.size && c.mtimeMs === stat.mtimeMs && c.offset >= stat.size) {
    cache.delete(file)
    cache.set(file, c)
    return c.summary
  }
  const version = `${identity}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
  const active = pending.get(file)
  if (active?.version === version) return (await active.read).summary

  // An append or replacement can start a new read while the old one is in flight.
  // Only the most recently requested snapshot may advance the cached cursor.
  const request = { version, read: readSummary(file, stat, identity, c) }
  pending.set(file, request)
  try {
    const next = await request.read
    if (pending.get(file) === request) {
      cache.delete(file)
      cache.set(file, next)
      if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
    }
    return next.summary
  } finally {
    if (pending.get(file) === request) pending.delete(file)
  }
}

async function readSummary(file: string, stat: Stats, identity: string, c?: Cached): Promise<Cached> {
  if (c) c = { ...c, summary: { ...c.summary } }
  const fh = await openTranscript(file)
  try {
    let prefix: Buffer | undefined
    if (!c || c.size !== stat.size || c.mtimeMs !== stat.mtimeMs) {
      const windows = await headTail(fh, SUMMARY_BYTES)
      const { head, tail } = windows
      prefix = windows.prefix
      const heads = head.map(parseEntry).filter((e): e is Entry => e !== null)
      const tails = head === tail ? heads : tail.map(parseEntry).filter((e): e is Entry => e !== null)
      const entries = head === tail ? heads : [...heads, ...tails]
      let custom: string | null = null
      for (const e of entries) {
        if (e.type === 'custom-title' && typeof e.customTitle === 'string') custom = e.customTitle
      }
      const first = heads.find((e) => isMainChatUserEntry(e) && promptText(e).trim() !== '')
      c = {
        identity,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        offset: c?.offset ?? 0,
        newlines: c?.newlines ?? 0,
        lastByte: c?.lastByte ?? 10,
        summary: {
          title: (custom ?? (first ? promptText(first) : null))?.slice(0, 512) ?? null,
          startedAt: heads.map(timestampOf).find(Boolean) ?? null,
          lastEntryAt: [...tails].reverse().map(timestampOf).find(Boolean) ?? null,
          lines: null,
          ...latestIdentity(entries),
        },
      }
    }
    const end = Math.min(c.offset + COUNT_SLICE_BYTES, stat.size)
    if (prefix && c.offset < prefix.length) countLines(c, prefix.subarray(c.offset, end))
    if (c.offset < end) countLines(c, await readWindow(fh, Buffer.allocUnsafe(end - c.offset), c.offset))
    c.summary.lines = c.offset >= stat.size ? c.newlines + (c.lastByte === 10 ? 0 : 1) : null
    return c
  } finally {
    await fh.close()
  }
}
