//! Only the committed prefix is covered by the metadata. Ignore interrupted appends.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, type Stats } from 'node:fs'
import fs from 'node:fs/promises'
import { copyBounded } from '../utils/bounded-copy'
import { warnLog } from '../logging'
import type { ArchiveMeta } from './transcript-archive'
import { looksResumable } from './transcript-probe'

function validLength(meta: ArchiveMeta) {
  return Number.isSafeInteger(meta.bytes) && meta.bytes > 0
}

// Each entry covers one specific file generation and one metadata commitment.
const checks = new Map<string, string>()
const identity = (s: Stats, m: ArchiveMeta) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs, m.bytes, m.sha256].join(':')
export function rememberVerified(file: string, meta: ArchiveMeta, stat: Stats) {
  if (!meta.sha256 || stat.size < meta.bytes) return
  checks.delete(file)
  checks.set(file, identity(stat, meta))
  if (checks.size > 512) checks.delete(checks.keys().next().value!)
}

export async function verifiedPrefix(file: string, meta: ArchiveMeta, stat: Stats): Promise<boolean> {
  if (!validLength(meta) || stat.size < meta.bytes) return false
  if (checks.get(file) === identity(stat, meta)) return true
  const sum = createHash('sha256')
  let bytes = 0
  for await (const part of createReadStream(file, { end: meta.bytes - 1 })) {
    const chunk = part as Buffer
    bytes += chunk.length
    sum.update(chunk)
  }
  if (bytes !== meta.bytes || sum.digest('hex') !== meta.sha256) return false
  if (identity(await fs.stat(file), meta) !== identity(stat, meta))
    throw new Error('Archive changed during verification')
  rememberVerified(file, meta, stat)
  return true
}

export async function restoreCopy(source: string, target: string, meta: ArchiveMeta): Promise<void> {
  if (!validLength(meta)) throw new Error('Invalid archive length')
  const tmp = target + '.restore-' + randomUUID()
  try {
    const sum = createHash('sha256')
    const bytes = await copyBounded(source, tmp, { limit: meta.bytes, onChunk: (chunk) => sum.update(chunk) })
    if (meta.sha256 === undefined) warnLog('Legacy archive has no checksum, checking length and records', { source })
    if (
      bytes !== meta.bytes ||
      (meta.sha256 !== undefined && sum.digest('hex') !== meta.sha256) ||
      !(await looksResumable(tmp))
    )
      throw new Error('Archive integrity check failed. Original retained for manual recovery.')
    // Both paths refuse to overwrite a live file created during verification.
    try {
      await fs.link(tmp, target)
    } catch (error) {
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? ''))
        throw error
      await fs.copyFile(tmp, target, fs.constants.COPYFILE_EXCL)
      if ((await fs.stat(target)).size !== bytes) {
        await fs.unlink(target)
        throw new Error('Short archive restore copy', { cause: error })
      }
    }
  } finally {
    await fs.rm(tmp, { force: true })
  }
}
