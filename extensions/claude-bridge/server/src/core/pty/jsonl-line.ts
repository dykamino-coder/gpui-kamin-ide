import fs from 'node:fs'
import { isTranscriptRecord } from '../../shared/jsonl-record'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

/** Parse transcript records without confusing nested payloads with bookkeeping. */
export function parseJsonlLine(line: string): JsonlEntry | null {
  try {
    const parsed: unknown = JSON.parse(line)
    return isTranscriptRecord(parsed) ? (parsed as JsonlEntry) : null
  } catch {
    return null
  }
}

/** The file existed by `at` (a transcript the resumed CLI did not start). */
export function bornBefore(file: string, at: number): boolean {
  try {
    return fs.statSync(file).birthtimeMs <= at
  } catch {
    return false
  }
}
