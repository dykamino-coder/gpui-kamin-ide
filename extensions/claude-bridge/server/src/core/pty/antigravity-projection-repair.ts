// Only a decoded, invalid cursor enters recovery. Filesystem errors are retryable
// and never authorize resetting a projection.
import fs from 'node:fs'
import { warnLog } from '../logging'
import { fileSize, present, sizeIfPresent } from '../utils/file-state'
import { StepLedger } from './antigravity-step-ledger'
import { migrateSource } from './antigravity-source-migration'

export function repairProjection(
  input: string,
  output: string,
  project: Parameters<typeof migrateSource>[0]['project'],
) {
  const steps = output + '.steps'
  const prev = steps + '.prev'
  for (const file of [steps, prev]) if (present(file)) StepLedger.load(file)
  const dir = fs.mkdtempSync(output + '.damaged-')
  const staged = dir + '/rebuilt'
  let publishing = false
  try {
    // Reuse the native replay and merge. Bridge-only notes, titles and switch
    // markers cannot be obtained from the native input by replay alone.
    const save = (file: string, name: string) => fs.copyFileSync(file, dir + '/' + name, fs.constants.COPYFILE_EXCL)
    save(output + '.cursor', 'cursor')
    if (present(steps)) save(steps, 'steps')
    if (present(prev)) save(prev, 'steps.prev')
    if (present(output)) {
      save(output, 'projection')
      fs.copyFileSync(dir + '/projection', staged)
    } else fs.writeFileSync(staged, '', { mode: 0o600 })
    const result = migrateSource({
      input,
      output: staged,
      project,
      cursor: { input: 0, output: 0, parent: null, source: input },
    })
    fs.writeFileSync(staged + '.cursor', JSON.stringify(result.cursor), { mode: 0o600 })
    // Cursor last: an interrupted publication leaves the invalid cursor as
    // a durable request to run recovery again, plus the prior generation.
    publishing = true
    fs.renameSync(staged, output)
    fs.renameSync(staged + '.steps', steps)
    result.ledger.file = steps
    if (present(prev)) fs.rmSync(prev)
    fs.renameSync(staged + '.cursor', output + '.cursor')
    warnLog('Recovered Antigravity projection from a damaged cursor', { backup: dir })
    return result
  } finally {
    if (!publishing) fs.rmSync(dir, { recursive: true, force: true })
  }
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
