// Slash commands from the composer use the same terminal as maintenance.
// Only the Enter which the coordinator owns can start a display receipt.
import { createHash } from 'node:crypto'
import { skillReloadPart } from '@kamin/bridge-submissions'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { saveRowReceipt } from './attachment-storage'

type Row = JsonlEntry & { promptId?: string; submissionId?: string }
interface Reload {
  since: number
  file: string | null
  echo?: { id: string; prompt?: string }
}
const pending = new WeakMap<PtySession, Reload>()

export function maintenanceEntered(session: PtySession, command?: string): void {
  if (command !== '/reload-skills') return void pending.delete(session)
  pending.set(session, { since: Date.now(), file: session.jsonlWatcher?.getFilePath() ?? null })
}

function reloadRecord(row: Row) {
  if (row.isSidechain || row.submissionId || !row.uuid || row.level === 'error' || row.level === 'warning') return
  const system = row.type === 'system' && row.subtype === 'local_command'
  const content = system ? row.content : row.type === 'user' ? row.message?.content : undefined
  if (typeof content !== 'string') return
  const part = skillReloadPart(content, system)
  if (!part) return
  const key = 'quiet-' + createHash('sha256').update(row.uuid).update('\0').update(content).digest('hex')
  return { part, key }
}

export function maintenanceReceipt(row: Row): string | undefined {
  return reloadRecord(row)?.key
}

/** A delayed read can also contain older identical commands. A new Enter,
 * another command, or a different file ends the match. No text goes to disk. */
export function noteMaintenanceRows(session: PtySession, rows: readonly Row[]): void {
  const reload = pending.get(session)
  if (!reload) return
  const root = session.conversation?.dir ?? session.settingsDir
  const file = session.jsonlWatcher?.getFilePath()
  if (!root || (reload.file && reload.file !== file)) return void pending.delete(session)
  for (const row of rows) {
    if (row.isSidechain || !row.timestamp || !(Date.parse(row.timestamp) >= reload.since)) continue
    if (row.type !== 'user' && !(row.type === 'system' && row.subtype === 'local_command')) continue
    const content = row.type === 'user' ? row.message?.content : row.content
    if (typeof content === 'string' && content.startsWith('<local-command-caveat>')) continue
    if (row.uuid === reload.echo?.id) continue
    const record = reloadRecord(row)
    if ((record?.part === 'echo' || record?.part === 'complete') && !reload.echo) {
      reload.echo = { id: row.uuid, prompt: row.promptId }
      reload.file = file ?? null
      saveRowReceipt(root, record.key, 'maintenance')
      if (record.part === 'complete') return void pending.delete(session)
      continue
    }
    pending.delete(session)
    if (record?.part !== 'success' || !reload.echo) return
    const same =
      reload.echo.prompt && row.promptId
        ? reload.echo.prompt === row.promptId
        : row.parentUuid
          ? row.parentUuid === reload.echo.id
          : !reload.echo.prompt && !row.promptId
    if (same) saveRowReceipt(root, record.key, 'maintenance')
    return
  }
}
