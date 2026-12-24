import type { JsonlEntryData } from '../../types/jsonl'
import { isInterruptUserEntry } from './prepare-jsonl-entries'
import { recordTime as timeOf } from '@kamin/bridge-client/transcript'
import { agentRow, timedMembers, toolAnswers, type ToolAnswer } from './turn-step-rows'

export interface WorkPauses {
  spans: Array<[number, number]>
  stoppedAt?: number
  /** Every answered call. The row of an answer is often not displayed: a
   *  service record between the call and its answer keeps them apart. */
  answers: Map<string, ToolAnswer>
}

/** Explicit engine/session stops only. A disconnected viewer does not mean
 * the engine stopped, and a long tool call is not evidence of idle time. */
export function isWorkStop(row: JsonlEntryData): boolean {
  if (row.isSidechain) return false
  if (isInterruptUserEntry(row)) return true
  return (row.type === 'assistant' || row.type === 'system') &&
    (row.isAbortedMidStream === true || row.interruptedByUser === true || row.subtype === 'turn_interrupted')
}

/** A restart record may be written long after the last engine record. End
 * work at that last record, then resume at the next engine record, rather
 * than counting the shutdown/reconnect/queue gap as work. `records` are all
 * rows of the segment, displayed or not. */
export function workPauses(rows: readonly JsonlEntryData[], records = rows): WorkPauses {
  const spans: Array<[number, number]> = []
  const answers = new Map<string, ToolAnswer>()
  for (const record of records) for (const row of timedMembers(record)) toolAnswers(row, answers)
  let lastWork: number | undefined
  let stoppedAt: number | undefined
  for (const entry of rows) {
    for (const row of timedMembers(entry)) {
      if (row.isSidechain) continue
      const at = timeOf(row)
      if (agentRow(row) && at !== undefined) {
        if (stoppedAt !== undefined && at >= stoppedAt) {
          if (at > stoppedAt) spans.push([stoppedAt, at])
          stoppedAt = undefined
        }
        lastWork = Math.max(lastWork ?? at, at)
      }
      if (isWorkStop(row)) stoppedAt ??= lastWork
    }
  }
  return { spans, answers, ...(stoppedAt !== undefined ? { stoppedAt } : {}) }
}
