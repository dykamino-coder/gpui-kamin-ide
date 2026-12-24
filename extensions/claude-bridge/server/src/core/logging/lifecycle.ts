// Persistent metadata only. Legacy logging accepts arbitrary payloads and must
// never share this volume. One server process owns the fixed rotation files.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { LifecycleEvent } from './lifecycle-events'
import { lifecycleRecord, type LifecycleFields } from './lifecycle-fields'

export { conversationRef, type DestroyReason, type ResumeEnd } from './lifecycle-fields'

export const LIFECYCLE_FILE_BYTES = 1024 * 1024
export const LIFECYCLE_BACKUPS = 4
const boot = randomUUID()
let sequence = 0
let lastWarning = -Infinity

/** Writes one listed event with its listed fields (lifecycle-fields.ts). */
export function lifecycleLog(event: LifecycleEvent, fields: LifecycleFields = {}): void {
  const known = lifecycleRecord(event, fields)
  if (!known) return
  const record = { v: 1, timestamp: new Date().toISOString(), boot, sequence: ++sequence, event, ...known }
  // No queue, handles or timer survive a write. Low-frequency lifecycle writes
  // are synchronous so a normal process exit cannot lose a queued termination.
  try {
    const directory = process.env.BRIDGE_LIFECYCLE_LOG_DIR || path.join(process.cwd(), 'logs', 'lifecycle')
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    const file = path.join(directory, 'lifecycle.jsonl')
    const line = JSON.stringify(record) + '\n'
    let size = 0
    try {
      size = fs.statSync(file).size
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (size + Buffer.byteLength(line) > LIFECYCLE_FILE_BYTES) {
      fs.rmSync(`${file}.${LIFECYCLE_BACKUPS}`, { force: true })
      for (let n = LIFECYCLE_BACKUPS - 1; n >= 0; n--) {
        const from = n ? `${file}.${n}` : file
        try {
          fs.renameSync(from, `${file}.${n + 1}`)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }
    }
    fs.appendFileSync(file, line, { mode: 0o600 })
  } catch {
    // Report only a fixed outcome; filesystem errors may contain private paths.
    if (Date.now() - lastWarning >= 60000) {
      lastWarning = Date.now()
      console.warn('[bridge] Lifecycle journal unavailable; lifecycle event omitted')
    }
  }
}
