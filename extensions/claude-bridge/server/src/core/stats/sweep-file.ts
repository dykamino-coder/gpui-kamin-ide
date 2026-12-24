// Reads what a transcript gained since the last time into the statistics.
//
// Rows are keyed by the record's uuid, so reading a line twice counts it once.
// They outlive the file: a deleted transcript stays counted, and a branch adds
// its records to those already there.
import path from 'path'
import type { DuckDBConnection } from '@duckdb/node-api'
import { EngineCostProjection } from '@kamin/bridge-contracts/engine-cost-projection'
import { isTranscriptRecord } from '../../shared/jsonl-record'
import { debugLog, warnLog } from '../logging'
import { readJsonlLines } from '../pty/jsonl-lines'
import { getDb } from './database/lifecycle'
import { scheduleRollupDrain } from './database/rollup'
import { ownerRevision } from './database/session-owners'
import { withStatsWrite } from './database/write-lock'
import { fillSessionModels } from './model-estimates'
import { SessionOwnership } from './sweep-attribution'
import { sweepCache, type JsonlFileInfo } from './sweep-cache'
import { readCursor, saveCursor, stampTranscript } from './sweep-cursor'
import { SessionMeta } from './sweep-session-meta'
import { clearSession, rewriteRows, SWEEP_BATCH_ROWS, writeBatch } from './sweep-store'
import { readSweepTokenRoster } from './sweep-token-roster'
import { TranscriptRows, type TranscriptRecord } from './transcript-rows'

/** Source bytes after which the place in the file is stored, rows or none. */
export const SWEEP_BATCH_BYTES = 8 * 1024 * 1024

export interface SweepResult {
  inserted: number
  /** There is more to read. */
  pending?: boolean
}

/** Files being read now. The live trigger of a chat can come while the periodic
 *  sweep reads the same file: the second caller shares that pass, and whatever
 *  was appended meanwhile is read by the next. */
const inFlight = new Map<string, Promise<SweepResult>>()

export function sweepFile(info: JsonlFileInfo, maxBytes: number): Promise<SweepResult> {
  const active = inFlight.get(info.path)
  if (active) return active
  const run = readNew(info, maxBytes).finally(() => inFlight.delete(info.path))
  inFlight.set(info.path, run)
  return run
}

async function readNew(info: JsonlFileInfo, maxBytes: number): Promise<SweepResult> {
  const file = await stampTranscript(info.path)
  if (!file) return { inserted: 0 }
  const { signature, size } = file
  const db = await getDb()
  const roster = await readSweepTokenRoster(db)
  const sessionId = path.basename(info.path, '.jsonl')
  const attributionVersion = `${roster.version}:${ownerRevision(sessionId)}`
  const cached = sweepCache.get(info.path)
  // However old a file is, only a change of it or of the owners needs a read.
  if (cached?.signature === signature && cached.attributionVersion === attributionVersion) return { inserted: 0 }

  const { offset, state, atEnd } = await readCursor(db, file)
  const projection = new EngineCostProjection(state)
  const save = (upTo: number) => saveCursor(db, file, upTo, projection.state)
  if (offset === 0) await clearSession(db, sessionId, () => save(0))

  const ownership = new SessionOwnership(db, sessionId, info, roster.tokens)
  const owner = await ownership.resolve()
  const attribution = ownership.key(owner)
  // A periodic check must not run an update over every unchanged old session.
  if (cached?.signature !== signature || cached.attribution !== attribution) await ownership.apply(owner)
  const remember = () => sweepCache.remember(info.path, { signature, attribution, attributionVersion })

  if (offset >= size) {
    if (!atEnd) await withStatsWrite(() => save(size))
    remember()
    if (offset === 0) scheduleRollupDrain()
    return { inserted: 0 }
  }

  const meta = new SessionMeta(projection.state)
  if (offset > 0) await meta.load(db, sessionId)
  const rows = new TranscriptRows({
    sessionId,
    projection,
    meta,
    fromStart: offset === 0,
    isStored: async (table, uuid) =>
      (await db.runAndReadAll(`SELECT uuid FROM ${table} WHERE uuid = ?`, [uuid])).getRowObjects().length > 0,
  })
  let consumed = offset
  let stored = offset
  let inserted = 0
  const store = async (): Promise<void> => {
    if (consumed === stored) return
    const batch = rows.take()
    await writeBatch(db, sessionId, batch, async () => {
      // A subagent shares its chat's place in the session list.
      if (!info.isSubagent) await meta.save(db, sessionId)
      await save(consumed)
    })
    inserted += batch.events.length
    stored = consumed
  }
  // Streamed, never loaded whole: after a restart the unread part can be all of
  // a transcript of hundreds of megabytes.
  for await (const line of readJsonlLines(info.path, { start: offset, end: size, background: true })) {
    if (consumed - offset >= maxBytes) break
    if (rows.size >= SWEEP_BATCH_ROWS || line.start - stored >= SWEEP_BATCH_BYTES) await store()
    const parsed = parseLine(line.text)
    // Still being written: it is read whole by a later sweep.
    if (!parsed && !line.terminated) break
    consumed = line.end
    if (parsed && isTranscriptRecord(parsed.record)) await rows.add(parsed.record as TranscriptRecord)
  }
  await store()

  const caughtUp = consumed >= size
  // Once per change of the file, not after every slice of a growing session.
  if (caughtUp) await fillModels(db, sessionId, info.parentSessionId)
  await ownership.apply(await ownership.current())
  scheduleRollupDrain()
  if (caughtUp) remember()
  return { inserted, pending: !caughtUp && consumed > offset }
}

function parseLine(text: string): { record: unknown } | null {
  try {
    return { record: JSON.parse(text) }
  } catch (error) {
    debugLog('jsonl-sweeper JSON line incomplete or invalid', {
      error: error instanceof Error ? error.name : 'parse failed',
    })
    return null
  }
}

async function fillModels(db: DuckDBConnection, sessionId: string, parentSessionId: string | null): Promise<void> {
  try {
    await fillSessionModels((sql, args) => rewriteRows(db, sessionId, sql, args), sessionId, parentSessionId)
  } catch (error) {
    warnLog('fillSessionModels failed', { sessionId, error: String(error) })
  }
}
