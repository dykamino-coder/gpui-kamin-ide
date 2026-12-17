import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Stats } from 'node:fs'
import type { ArchiveMeta } from './transcript-archive'

const MAX_VERSIONS = 3

// Preserve the old generation without removing the tip from the restore path.
// Hard links avoid copying long histories twice on a rewrite.
async function keepVersion(dir: string, target: string, meta: ArchiveMeta | null): Promise<void> {
  const versions = path.join(dir, 'versions')
  await fsp.mkdir(versions, { recursive: true })
  const stamp = (meta?.archivedAt || new Date().toISOString()).replace(/[^0-9A-Za-z]/g, '')
  const version = path.join(versions, `transcript-${stamp}.jsonl`)
  const staged = version + '.tmp'
  try {
    try {
      await fsp.link(target, staged)
    } catch (err) {
      if (!['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS', 'EMLINK'].includes((err as NodeJS.ErrnoException).code ?? ''))
        throw err
      await fsp.copyFile(target, staged)
    }
    await fsp.rename(staged, version)
  } catch (err) {
    await fsp.unlink(staged).catch(() => {})
    throw err
  }
  const all = (await fsp.readdir(versions)).filter((f) => /^transcript-[0-9A-Za-z]+\.jsonl$/.test(f)).sort()
  for (const old of all.slice(0, Math.max(0, all.length - MAX_VERSIONS))) {
    await fsp.rm(path.join(versions, old), { force: true })
  }
}

const COPY_CHUNK = 1024 * 1024

/** Copy at most the first `size` bytes of a live transcript; a source that
 *  shrank meanwhile ends the copy early (the caller's stat check then drops it).
 *  Not copyFile: libuv (1.52.1, Node 26.15) loops forever when the source
 *  shrinks during the copy, and a resume repair truncates the transcript an
 *  archive may be copying: that held the conversation's archive lock and every
 *  later start of the chat (SLEEP-MODE-182). */
async function copyPrefix(source: string, target: string, size: number): Promise<void> {
  const from = await fsp.open(source, 'r')
  try {
    const to = await fsp.open(target, 'w', 0o600)
    try {
      const buf = Buffer.allocUnsafe(Math.max(1, Math.min(COPY_CHUNK, size)))
      for (let pos = 0; pos < size; ) {
        const { bytesRead } = await from.read(buf, 0, Math.min(buf.length, size - pos), pos)
        if (bytesRead === 0) break
        for (let done = 0; done < bytesRead; ) {
          const { bytesWritten } = await to.write(buf, done, bytesRead - done, pos + done)
          done += bytesWritten
        }
        pos += bytesRead
      }
    } finally {
      await to.close()
    }
  } finally {
    await from.close()
  }
}

export async function publishTranscript(
  live: string,
  target: string,
  before: Stats,
  next: ArchiveMeta,
  previous: ArchiveMeta | null | undefined,
  resumable: (file: string) => Promise<boolean>,
): Promise<boolean> {
  const dir = path.dirname(target)
  const tmp = target + '.tmp'
  const metadata = path.join(dir, 'meta.json')
  await fsp.mkdir(dir, { recursive: true })
  try {
    await copyPrefix(live, tmp, before.size)
    const after = await fsp.stat(live)
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino) {
      await fsp.unlink(tmp)
      return false
    }
    if (!(await resumable(tmp))) {
      await fsp.unlink(tmp)
      return false
    }
    await fsp.writeFile(metadata + '.tmp', JSON.stringify(next, null, 2))
    if (previous !== undefined) await keepVersion(dir, target, previous)
    await fsp.rename(tmp, target)
    await fsp.rename(metadata + '.tmp', metadata)
    return true
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {})
    await fsp.unlink(metadata + '.tmp').catch(() => {})
    throw err
  }
}
