import { isTranscriptRecord } from '../../shared/jsonl-record'
import type { JsonlLine } from './jsonl-lines'
import type { Tagged } from './jsonl-replay'

/** A torn tail must be retried. Other non-records may be skipped. */
export function subagentRecord(line: JsonlLine): Tagged | null | 'incomplete' {
  let record: Tagged
  try {
    record = JSON.parse(line.text) as Tagged
  } catch {
    return line.terminated ? null : 'incomplete'
  }
  if (!isTranscriptRecord(record)) return null
  record._pos = line.start
  record._posEnd = line.end
  return record
}
