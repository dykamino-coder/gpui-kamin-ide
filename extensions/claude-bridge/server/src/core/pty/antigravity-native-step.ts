// One line of agy's transcript.jsonl as a step of the trajectory.
import { FINISHED_STATUSES, HIDDEN_STATUSES, UNFINISHED_STATUSES } from './antigravity-steps'
import { isRecord } from '@kamin/bridge-contracts/is-record'

export interface NativeStep {
  row: Record<string, unknown> & { type: string; status: string }
  /** Its step_index; null for a record that carries none. */
  index: number | null
  /** Still being written: a line with a final status comes later. */
  unfinished: boolean
}

/** Null for a line that is not projected; a broken or unknown one is reported. */
export function nativeStep(line: string, diagnostic: (reason: string) => void): NativeStep | null {
  let row: unknown
  try {
    row = JSON.parse(line)
  } catch {
    diagnostic('invalid JSON')
    return null
  }
  if (!isRecord(row) || typeof row.type !== 'string' || typeof row.status !== 'string') {
    diagnostic('non-step record')
    return null
  }
  const status = row.status
  const index = Number.isSafeInteger(row.step_index) && Number(row.step_index) >= 0 ? Number(row.step_index) : null
  const unfinished = UNFINISHED_STATUSES.has(status)
  // A cleared or invalid step is not shown, but it holds its step_index: the
  // projection still counts it (projectStep), so it is keyed like any step.
  if (HIDDEN_STATUSES.has(status) && index === null) return null
  // An unknown status may be a new intermediate one: wait for a final line.
  if (!unfinished && !FINISHED_STATUSES.has(status) && !HIDDEN_STATUSES.has(status)) {
    diagnostic(`unknown step status ${status.slice(0, 40)}`)
    return null
  }
  return { row: row as NativeStep['row'], index, unfinished }
}
