// A projection pass commits by renaming its prepared cursor. Until that
// rename the old cursor owns both the output prefix and the step ledger.
import fs from 'node:fs'
import { present, readIfPresent, sizeIfPresent } from '../utils/file-state'
import type { Cursor } from './antigravity-cursor'
import { checkedCursor } from './antigravity-cursor-validation'
import type { StepLedger } from './antigravity-step-ledger'

export const projectionSidecars = [
  '.cursor',
  '.cursor.tmp',
  '.cursor.pending',
  '.steps',
  '.steps.prev',
  '.steps.next',
  '.steps.before',
]

export function commitSteps(output: string, cursor: Cursor, ledger: StepLedger): void {
  const file = output + '.cursor'
  const pending = file + '.pending'
  const before = sizeIfPresent(ledger.file) ?? null
  // Only a complete record can authorize rollback. A partial .tmp is inert.
  fs.writeFileSync(file + '.tmp', JSON.stringify({ ...cursor, ledgerBefore: before }), { mode: 0o600 })
  fs.renameSync(file + '.tmp', pending)
  const backup = ledger.file + '.before'
  const replaced = ledger.flush(before === null ? undefined : backup)
  fs.renameSync(pending, file)
  if (replaced) fs.rmSync(backup, { force: true })
}

/** Idempotent even if recovery itself is interrupted. A normal append needs
 * only its previous length. Rewriting a branch keeps the previous file by
 * rename, without copying a large ledger on the main thread. */
export function recoverSteps(output: string): void {
  const steps = output + '.steps'
  const backup = steps + '.before'
  const pending = output + '.cursor.pending'
  const raw = readIfPresent(() => fs.readFileSync(pending, 'utf8'))
  if (raw === undefined) {
    if (present(backup)) fs.rmSync(backup)
    return
  }
  const record = JSON.parse(raw)
  checkedCursor(record)
  const size = record.ledgerBefore
  if (size !== null && (!Number.isSafeInteger(size) || size < 0)) throw new Error('Invalid pending ledger size')
  if (present(backup)) {
    if (fs.statSync(backup).size !== size) throw new Error('Invalid prior step ledger')
    fs.renameSync(backup, steps)
  } else if (size === null) {
    // A native rewind moved the original to .steps.prev before this pass.
    fs.rmSync(steps, { force: true })
  } else {
    const length = fs.statSync(steps).size
    if (length < size) throw new Error('Step ledger is truncated')
    if (length > size) fs.truncateSync(steps, size)
  }
  fs.rmSync(pending)
}
