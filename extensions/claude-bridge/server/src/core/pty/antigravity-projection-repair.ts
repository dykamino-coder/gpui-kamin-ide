//! Курсор публикуется последним. После обрыва продолжаем только готовую замену.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { warnLog } from '../logging'
import { fileSize, present, sizeIfPresent } from '../utils/file-state'
import { StepLedger } from './antigravity-step-ledger'

export async function backupDamaged(output: string) {
  const steps = output + '.steps'
  for (const file of [steps, steps + '.prev']) if (present(file)) await StepLedger.load(file, true).prepare()
  const dir = output + '.damaged-' + randomUUID()
  fs.mkdirSync(dir, { mode: 0o700 })
  try {
    for (const [suffix, name] of [
      ['.cursor', 'cursor'],
      ['', 'projection'],
      ['.steps', 'steps'],
      ['.steps.prev', 'steps.prev'],
    ] as const) {
      if (suffix === '.cursor' || present(output + suffix))
        await fs.promises.copyFile(output + suffix, path.join(dir, name), fs.constants.COPYFILE_EXCL)
    }
    warnLog('Saved Antigravity projection with damaged cursor', { backup: dir })
    return dir
  } catch (error) {
    await fs.promises.rm(dir, { recursive: true, force: true })
    throw error
  }
}

// Переименование каталога служит решением о публикации. У каждого файла
// ровно два положения, поэтому обрыв между любыми двумя rename безопасен.
export function finishPublication(output: string) {
  const ready = output + '.ready'
  if (!present(ready)) return
  for (const suffix of ['', '.steps', '.cursor']) {
    const staged = path.join(ready, 'next' + suffix)
    if (present(staged)) fs.renameSync(staged, output + suffix)
  }
  fs.rmSync(output + '.steps.prev', { force: true })
  fs.rmdirSync(ready)
}

export function requireEmptyProjection(output: string, steps: string, error: unknown): void {
  // Older empty projections have no cursor until their first committed step.
  // Only that empty state is recoverable; never reset uncommitted history.
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  if (present(`${output}.cursor`)) throw error
  const length = sizeIfPresent(output)
  if (length) throw error
  if (fileSize(steps)) {
    if (length !== undefined) throw error
    // Both the cursor and its projection are gone. Retain the orphan
    // ledger separately so that it cannot suppress native replay.
    fs.renameSync(steps, fs.mkdtempSync(output + '.orphan-') + '/steps')
  }
}
