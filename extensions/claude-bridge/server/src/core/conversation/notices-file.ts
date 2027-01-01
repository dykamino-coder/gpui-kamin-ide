// The service rows of a chat, kept beside its transcript: every replay shows
// each after the record it follows (pty/restart-notice.ts), and no engine reads
// them. Why a turn failed is kept here too: Claude writes it as an answer of its
// own, which a resume has to take out of the transcript (pty/jsonl-repair.ts).
import fs from 'node:fs'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { warnLog } from '../logging'
import { readIfPresent } from '../utils/file-state'
import { appendRecord } from './journal-record'

export const noticesFile = (transcript: string): string => `${transcript}.bridge-notices.jsonl`

/** A failed turn as the CLI recorded it, `parentUuid` being a record that stays. */
export interface FailedTurn {
  uuid: string
  parentUuid: string | null
  timestamp?: unknown
  sessionId?: unknown
  error?: unknown
  text: string
}

/** Keeps the failures a repair takes out of the transcript, each once. */
export function keepFailedTurns(transcript: string, failures: readonly FailedTurn[]): void {
  if (!failures.length) return
  const file = noticesFile(transcript)
  try {
    const held = readIfPresent(() => fs.readFileSync(file, 'utf8')) ?? ''
    for (const { text, error, ...row } of failures) {
      if (held.includes(`"uuid":"${row.uuid}"`)) continue
      appendRecord(file, {
        type: 'system',
        level: 'error',
        error: typeof error === 'string' ? error : 'unknown',
        content: text,
        ...row,
      } as unknown as JsonlEntry)
    }
  } catch (error) {
    warnLog('The reason of a failed turn was not kept', { code: (error as NodeJS.ErrnoException)?.code })
  }
}

/** A chat that moves to a log of its own takes its service rows along. The words of a cut answer stay behind:
 *  the log has them as a row (engine-switch.ts), and their proof is of the old transcript. */
export function copyNotices(from: string, to: string): void {
  try {
    const held = readIfPresent(() => fs.readFileSync(noticesFile(from), 'utf8')) ?? ''
    const rows = held.split('\n').flatMap((line) => {
      try {
        const row = JSON.parse(line) as Record<string, unknown>
        delete row.interruptedPreview
        delete row.proof
        return [JSON.stringify(row) + '\n']
      } catch {
        return [] // a torn append
      }
    })
    if (rows.length) fs.writeFileSync(noticesFile(to), rows.join(''), { mode: 0o600 })
  } catch (error) {
    warnLog('The service rows of a chat were not copied', { code: (error as NodeJS.ErrnoException)?.code })
  }
}
