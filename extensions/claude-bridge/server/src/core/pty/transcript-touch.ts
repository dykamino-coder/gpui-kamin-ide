// Is the transcript still the file the client holds the start of?
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import {
  canResume,
  fingerprintTranscript,
  isRecordBoundary,
  recordUuidMatches,
  type TranscriptFingerprint,
} from './jsonl-fingerprint'
import type { Tagged } from './jsonl-replay'

/** The last record the client holds, by its place in the file. */
export interface ShownRecord {
  lastPos?: number
  lastUuid?: string
}

/** Where the shown history ends in the file, and the record that proves it. */
export type HistoryEnd = ShownRecord & { head: string; pos: number }

export function lastRecord(entries: readonly JsonlEntry[]): ShownRecord | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const { uuid, _pos } = entries[i] as Tagged
    if (uuid && _pos !== undefined) return { lastPos: _pos, lastUuid: uuid }
  }
  return undefined
}

export async function holdsPrefix(
  filePath: string,
  fp: TranscriptFingerprint | null,
  held: ShownRecord & { head?: string; pos: number },
): Promise<boolean> {
  return (
    canResume(fp, held.head, held.pos) &&
    (await isRecordBoundary(filePath, held.pos)) &&
    (await recordUuidMatches(filePath, held.lastPos, held.lastUuid))
  )
}

/** Did only the file's time change? Claude sets it on each resume and `/clear`
 *  (utimes, seen on 2.1.354), and each replayed the whole chat: the screen went
 *  blank and filled again with the same rows. A write stamps both times alike;
 *  a set time differs from the change time. The content is proved the way a
 *  reconnecting client's cursor is. */
export async function onlyTouched(
  filePath: string,
  stat: { mtimeMs: number; ctimeMs: number },
  end: HistoryEnd | null,
): Promise<boolean> {
  if (stat.mtimeMs === stat.ctimeMs || !end?.lastUuid) return false
  return holdsPrefix(filePath, await fingerprintTranscript(filePath), end)
}
