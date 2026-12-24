// Writing one generation of a transcript into its archive: what grew is
// appended to the kept copy, what was rewritten replaces it, and the generation
// it replaces stays as a compressed version.
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, type Stats } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createZstdCompress } from 'node:zlib'
import { copyBounded } from '../utils/bounded-copy'
import { readRange } from './jsonl-lines'
import type { ArchiveMeta } from './transcript-archive'
import { looksResumable } from './transcript-probe'

const MAX_VERSIONS = 3
/** A kept generation; servers before the compression wrote plain ones. */
export const VERSION_NAME = /^transcript-[0-9A-Za-z]+\.jsonl(?:\.zst)?$/
const CHUNK = 1024 * 1024
const ENDS = 64 * 1024

/** What became of an attempt; `refused`: the live file is torn or was rewritten meanwhile. */
export type ArchiveOutcome = 'appended' | 'replaced' | 'refused'
type NextMeta = Omit<ArchiveMeta, 'sha256'>

// Preserve the old generation without removing the tip from the restore path.
// Nothing but a person recovering a chat reads it, so it is kept compressed.
async function keepVersion(dir: string, target: string, meta: ArchiveMeta | null): Promise<void> {
  const versions = path.join(dir, 'versions')
  await fsp.mkdir(versions, { recursive: true })
  const stamp = (meta?.archivedAt || new Date().toISOString()).replace(/[^0-9A-Za-z]/g, '')
  const version = path.join(versions, `transcript-${stamp}.jsonl.zst`)
  const staged = version + '.tmp'
  try {
    await pipeline(createReadStream(target), createZstdCompress(), createWriteStream(staged, { mode: 0o600 }))
    await fsp.rename(staged, version)
  } catch (err) {
    await fsp.unlink(staged).catch(() => {})
    throw err
  }
  const all = (await fsp.readdir(versions)).filter((f) => VERSION_NAME.test(f)).sort()
  for (const old of all.slice(0, Math.max(0, all.length - MAX_VERSIONS))) {
    await fsp.rm(path.join(versions, old), { force: true })
  }
}

/** Stages the metadata, lets `publish` put its transcript in place, and only
 *  then replaces the old one: a full disk shows before anything has changed. */
async function withMeta(dir: string, meta: ArchiveMeta, publish: () => Promise<void>): Promise<void> {
  const file = path.join(dir, 'meta.json')
  try {
    await fsp.writeFile(file + '.tmp', JSON.stringify(meta, null, 2))
    await publish()
    await fsp.rename(file + '.tmp', file)
  } catch (err) {
    await fsp.unlink(file + '.tmp').catch(() => {})
    throw err
  }
}

/** The live file is no longer what `before` saw and `copy` holds. Rows that its
 *  writer added meanwhile are no such change: the copy is how the file begins.
 *  An edit in the middle that also made it longer shows in the sum next time. */
async function rewrittenSince(live: string, before: Stats, copy: string): Promise<boolean> {
  const after = await fsp.stat(live)
  if (after.ino !== before.ino || after.size < before.size) return true
  if (after.size === before.size) return after.mtimeMs !== before.mtimeMs
  return !(await sharesEnds(copy, before.size, live, after.size))
}

/**
 * Appends what the live file grew by since `meta` was archived, instead of
 * writing the whole transcript again at each stop and resume of its chat.
 * 'rewritten': it did not only grow, so nothing was touched. A repair edits the
 * file in place, possibly in the middle, so the whole archived part is compared,
 * by its sum. Until the metadata is written the archive is its first
 * `meta.bytes` bytes: a crash in between loses nothing.
 */
export async function appendTranscript(
  live: string,
  target: string,
  before: Stats,
  next: NextMeta,
  meta: ArchiveMeta | null,
): Promise<Exclude<ArchiveOutcome, 'replaced'> | 'rewritten'> {
  if (!meta?.sha256 || before.size < meta.bytes) return 'rewritten'
  // The kept copy itself may be damaged; then the whole live file replaces it.
  if (!(await sharesEnds(target, meta.bytes, live, before.size))) return 'rewritten'
  const from = await fsp.open(live, 'r')
  try {
    const sum = createHash('sha256')
    const buf = Buffer.allocUnsafe(CHUNK)
    /** Reads [start, end); false when the file ended before `end`. */
    const read = async (start: number, end: number, write?: (chunk: Buffer, at: number) => Promise<void>) => {
      for (let at = start; at < end;) {
        const { bytesRead } = await from.read(buf, 0, Math.min(CHUNK, end - at), at)
        if (bytesRead === 0) return false
        const chunk = buf.subarray(0, bytesRead)
        sum.update(chunk)
        await write?.(chunk, at)
        at += bytesRead
      }
      return true
    }
    if (!(await read(0, meta.bytes)) || sum.copy().digest('hex') !== meta.sha256) return 'rewritten'
    if (!(await looksResumable(live, before.size))) return 'refused'
    const tip = await fsp.open(target, 'r+')
    let confirmed = false
    try {
      await tip.truncate(meta.bytes) // What an append cut short left behind.
      const whole = await read(meta.bytes, before.size, async (chunk, at) => {
        for (let done = 0; done < chunk.length;)
          done += (await tip.write(chunk, done, chunk.length - done, at + done)).bytesWritten
      })
      if (!whole || (await rewrittenSince(live, before, target))) return 'refused'
      // On disk before the metadata that vouches for it.
      await withMeta(path.dirname(target), { ...next, sha256: sum.digest('hex') }, () => tip.datasync())
      confirmed = true
      return 'appended'
    } finally {
      // Best effort: the bytes past `meta.bytes` count for nothing either way.
      if (!confirmed) await tip.truncate(meta.bytes).catch(() => {})
      await tip.close()
    }
  } finally {
    await from.close()
  }
}

/** The file `tip` (its first `tipSize` bytes) begins and ends as the same bytes
 *  of `live` do. Bounded reads: a screen, not a proof. */
export async function sharesEnds(tip: string, tipSize: number, live: string, liveSize: number): Promise<boolean> {
  if (tipSize > liveSize) return false
  const n = Math.min(ENDS, tipSize)
  for (const start of [0, tipSize - n]) {
    const [kept, now] = await Promise.all([readRange(tip, start, start + n), readRange(live, start, start + n)])
    if (kept.length < n || !kept.equals(now)) return false
  }
  return true
}

/** Puts the whole live file in place of the kept copy. `previous`: the replaced
 *  generation's metadata, to keep it as a version; undefined keeps none. */
export async function publishTranscript(
  live: string,
  target: string,
  before: Stats,
  next: NextMeta,
  previous: ArchiveMeta | null | undefined,
): Promise<Exclude<ArchiveOutcome, 'appended'>> {
  const dir = path.dirname(target)
  const tmp = target + '.tmp'
  await fsp.mkdir(dir, { recursive: true })
  try {
    const sum = createHash('sha256')
    // The live file may shrink under the copy (a resume repair): utils/bounded-copy.md.
    await copyBounded(live, tmp, { limit: before.size, onChunk: (chunk) => sum.update(chunk) })
    if ((await rewrittenSince(live, before, tmp)) || !(await looksResumable(tmp))) {
      await fsp.unlink(tmp)
      return 'refused'
    }
    await withMeta(dir, { ...next, sha256: sum.digest('hex') }, async () => {
      if (previous !== undefined) await keepVersion(dir, target, previous)
      await fsp.rename(tmp, target)
    })
    return 'replaced'
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {})
    throw err
  }
}
