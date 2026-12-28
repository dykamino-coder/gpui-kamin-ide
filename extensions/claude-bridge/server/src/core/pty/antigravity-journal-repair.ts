// Bridge's first imports kept the user's text in a field agy no longer reads.
import { isBusy, retryBusy } from './antigravity-busy'
import fs from 'node:fs'
import Database from 'better-sqlite3'
import { warnLog } from '../logging'
import { antigravityDatabase } from './antigravity-database'
import { userText } from './antigravity-import-steps'
import { bytes, message, protobufFields } from './antigravity-protobuf'

/** Marks a journal whose imported USER_INPUT text is in the current fields. */
export const MIGRATION = 'user_input_text_2_3'

/** The repaired step payload, or null when its text is already in both current fields. */
function repairedUserInput(payload: Buffer): Buffer | null {
  let changed = false
  const repaired = protobufFields(payload).map((field) => {
    if (field.field !== 19 || field.wire !== 2) return field.raw
    const body = protobufFields(field.value)
    const current = body.find((part) => part.field === 2 && part.wire === 2 && part.value.length)
    const text = current ?? body.find((part) => part.field === 1 && part.wire === 2)
    if (!text || (current && body.some((part) => part.field === 3))) return field.raw
    changed = true
    const rest = body.filter((part) => part.field !== 1 && part.field !== 2 && part.field !== 3)
    return bytes(19, message(...userText(text.value), ...rest.map((part) => part.raw)))
  })
  return changed ? message(...repaired) : null
}

function repairImportedUserInputs(db: Database.Database): void {
  // Only Bridge-authored steps carry receipts; a CLI-only journal has nothing to repair.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bridge_imports'").get()) return
  db.exec('CREATE TABLE IF NOT EXISTS bridge_import_migrations (name text PRIMARY KEY)')
  if (db.prepare('SELECT 1 FROM bridge_import_migrations WHERE name=?').get(MIGRATION)) return
  const update = db.prepare('UPDATE steps SET step_payload=? WHERE idx=?')
  // Receipts must match the current metadata: never modify CLI-authored or rewound steps.
  const indexes = db
    .prepare(
      `SELECT s.idx FROM bridge_imports b
    JOIN steps s ON s.idx=b.idx AND s.metadata=b.metadata WHERE s.step_type=14 AND s.step_format=0`,
    )
    .pluck()
    .all() as number[]
  // One payload (with its inline images) in memory at a time.
  const payload = db.prepare('SELECT step_payload FROM steps WHERE idx=?').pluck()
  for (const idx of indexes) {
    try {
      const repaired = repairedUserInput(payload.get(idx) as Buffer)
      if (repaired) update.run(repaired, idx)
    } catch (error) {
      // An unreadable step stays as it is; it must not block the others or new steps.
      warnLog('Antigravity journal repair skipped an unreadable imported step', {
        idx,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  db.prepare('INSERT INTO bridge_import_migrations VALUES (?)').run(MIGRATION)
}

/** Run the imported-step repair under the database write lock. A failure is
 * logged and never prevents the caller from writing or starting the CLI. */
export function repairJournal(db: Database.Database): void {
  try {
    db.transaction(() => repairImportedUserInputs(db)).immediate()
  } catch (error) {
    if (isBusy(error)) throw error
    warnLog('Antigravity journal repair failed', { error: error instanceof Error ? error.message : String(error) })
  }
}

/** Repair a native conversation before the CLI opens it, even when Bridge
 * has nothing new to deliver into it. Idempotent. */
export function repairAntigravityJournal(id: string): Promise<void> {
  return retryBusy(() => repairSavedJournal(id))
}

function repairSavedJournal(id: string): void {
  const file = antigravityDatabase(id)
  if (!file || !fs.existsSync(file)) return
  let db: Database.Database | undefined
  try {
    // Read-only probe first: an already repaired or CLI-only journal is not touched.
    db = new Database(file, { timeout: 0, readonly: true, fileMustExist: true })
    const pending =
      !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bridge_imports'").get() &&
      !(
        db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bridge_import_migrations'").get() &&
        db.prepare('SELECT 1 FROM bridge_import_migrations WHERE name=?').get(MIGRATION)
      )
    db.close()
    db = undefined
    if (!pending) return
    db = new Database(file, { timeout: 0, fileMustExist: true })
    repairJournal(db)
  } catch (error) {
    if (isBusy(error)) throw error
    warnLog('Antigravity journal repair could not open the conversation', {
      error: error instanceof Error ? error.message : String(error),
    })
  } finally {
    db?.close()
  }
}
