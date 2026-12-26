//! Метаданные подтверждают ровно один префикс. Остаток после сбоя записи не входит в него.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import { copyBounded } from '../utils/bounded-copy'
import { warnLog } from '../logging'
import type { ArchiveMeta } from './transcript-archive'
import { looksResumable } from './transcript-probe'

function validLength(meta: ArchiveMeta) {
  return Number.isSafeInteger(meta.bytes) && meta.bytes > 0
}

export async function verifiedPrefix(file: string, meta: ArchiveMeta): Promise<boolean> {
  if (!validLength(meta)) return false
  const sum = createHash('sha256')
  let bytes = 0
  for await (const part of createReadStream(file, { end: meta.bytes - 1 })) {
    const chunk = part as Buffer
    bytes += chunk.length
    sum.update(chunk)
  }
  return bytes === meta.bytes && sum.digest('hex') === meta.sha256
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
    // Создание ссылки атомарно отказывает, если за время проверки появился живой журнал.
    await fs.link(tmp, target)
  } finally {
    await fs.rm(tmp, { force: true })
  }
}
