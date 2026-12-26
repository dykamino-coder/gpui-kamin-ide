//! Публикуем только полностью записанный журнал. При отказе диска исходник остаётся пригодным для повтора.
import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import fs from 'node:fs/promises'
import { debugLog, warnLog } from '../logging'
import { copyBounded, writeFully } from '../utils/bounded-copy'
import { backUpTail, dropOldTails } from './repair-backups'

export async function publishRepair(
  file: string,
  before: Stats,
  start: number,
  original: Buffer,
  replacement: Buffer,
): Promise<boolean> {
  const backup = await backUpTail(file, start, original)
  if (!backup) return false
  const stage = file + '.repair-' + randomUUID()
  try {
    if ((await copyBounded(file, stage, { limit: start, mode: before.mode & 0o777 })) !== start)
      throw new Error('Transcript shrank during repair')
    const out = await fs.open(stage, 'r+')
    try {
      await writeFully(out, replacement, start)
      await out.datasync()
    } finally {
      await out.close()
    }
    const now = await fs.stat(file)
    if (
      now.ino !== before.ino ||
      now.dev !== before.dev ||
      now.size !== before.size ||
      now.mtimeMs !== before.mtimeMs ||
      now.ctimeMs !== before.ctimeMs
    ) {
      warnLog('repairJsonl skipped: transcript changed during analysis', { jsonlPath: file })
      await fs.rm(backup, { force: true })
      return false
    }
    await fs.rename(stage, file)
  } finally {
    await fs.rm(stage, { force: true })
  }
  await dropOldTails(file)
  debugLog('repairJsonl: transcript tail repaired', { jsonlPath: file })
  return true
}
