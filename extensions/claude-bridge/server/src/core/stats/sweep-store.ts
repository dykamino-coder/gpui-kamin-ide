// What the sweeper writes for a session, each write one transaction. A batch
// commits its rows, their rollup marks, the session's figures and the place in
// the file together, so a crash resumes before or after it, never in its middle.
import type { DuckDBConnection, DuckDBValue } from '@duckdb/node-api'
import { insertCostGroupsSql, insertEngineCostsSql, insertUsageGroupsSql } from './database/engine-costs'
import { markDirtySql } from './database/rollup-schema'
import { markRowsDirtySql } from './database/rollup-window'
import { writeTransaction } from './database/transaction'
import { dedupeByUuid } from './jsonl-batch'
import type { TranscriptBatch } from './transcript-rows'

/** One transaction never writes more rows of one kind in a statement. A single
 *  statement for many rows: one round trip per row held the only write turn
 *  ~10 ms each, minutes for a large transcript. */
export const SWEEP_BATCH_ROWS = 500

const holes = (count: number): string => Array.from({ length: count }, () => '?').join(', ')

// A row already there is rewritten only when it gains data: the 1h share of a
// cache write, the fast mode, or the engine of a codex line read before engines
// were recorded. Claude rows keep NULL (= claude, standard speed), so reading
// them again writes nothing.
const insertEventsSql = (rows: number): string => `
  INSERT INTO jsonl_events
    (uuid, session_id, timestamp, type, model, input_tokens, output_tokens,
     cache_read_tokens, cache_write_tokens, tool_name, message_id, cache_write_1h_tokens, engine, fast)
  VALUES ${Array.from({ length: rows }, () => `(${holes(14)})`).join(', ')}
  ON CONFLICT (uuid) DO UPDATE SET
    cache_write_1h_tokens = GREATEST(jsonl_events.cache_write_1h_tokens, excluded.cache_write_1h_tokens),
    engine = COALESCE(jsonl_events.engine, excluded.engine),
    fast = COALESCE(jsonl_events.fast, excluded.fast),
    type = excluded.type
  WHERE excluded.cache_write_1h_tokens > jsonl_events.cache_write_1h_tokens
    OR (jsonl_events.fast IS NULL AND excluded.fast)
    OR (jsonl_events.engine IS NULL AND excluded.engine = 'codex')
    OR jsonl_events.type IS DISTINCT FROM excluded.type
`

const deletePhantomsSql = (rows: number): string =>
  `DELETE FROM jsonl_events WHERE type = 'assistant' AND uuid IN (${holes(rows)})`

const retypeServicesSql = (rows: number): string =>
  `UPDATE jsonl_events SET type = 'service' WHERE session_id = ? AND uuid IN (${holes(rows)})`

const SESSION_TABLES = [
  'jsonl_events',
  'engine_costs',
  'engine_cost_allocations',
  'engine_usage_groups',
  'engine_cost_groups',
]

const SQL_CLEAR_SESSION_META = `
  UPDATE session_tokens SET title = NULL, last_context = 0, compact_boundaries = 0,
    pre_boundary_snapshots = '[]', context_tokens = 0
  WHERE session_id = ?
`

async function markDirty(db: DuckDBConnection, { sql, params }: { sql: string; params: DuckDBValue[] }): Promise<void> {
  if (params.length) await db.run(sql, params)
}

function* chunks<T>(rows: readonly T[]): Generator<T[]> {
  for (let i = 0; i < rows.length; i += SWEEP_BATCH_ROWS) yield rows.slice(i, i + SWEEP_BATCH_ROWS)
}

/** Forgets what was derived from a transcript that is read from its start. */
export function clearSession(db: DuckDBConnection, sessionId: string, saveCursor: () => Promise<void>): Promise<void> {
  return writeTransaction(db, 'session reset', async () => {
    for (const table of SESSION_TABLES) await db.run(`DELETE FROM ${table} WHERE session_id = ?`, [sessionId])
    await markDirty(db, markDirtySql([sessionId]))
    await db.run(SQL_CLEAR_SESSION_META, [sessionId])
    await saveCursor()
  })
}

/** Changes rows of a session that are already counted. The rollup is refreshed
 *  only when a row really changed: an update that finds nothing queues nothing. */
export function rewriteRows(db: DuckDBConnection, sessionId: string, sql: string, args: DuckDBValue[]): Promise<void> {
  return writeTransaction(db, 'session rewrite', async () => {
    const { rowsChanged } = await db.run(sql, args)
    if (Number(rowsChanged) > 0) await markDirty(db, markDirtySql([sessionId]))
  })
}

/** Stores a batch; `finish` adds what commits with it. */
export function writeBatch(
  db: DuckDBConnection,
  sessionId: string,
  batch: TranscriptBatch,
  finish: () => Promise<void>,
): Promise<void> {
  // ON CONFLICT covers only committed rows: a repeat inside the transaction
  // would fail its COMMIT (jsonl-batch.ts).
  const events = dedupeByUuid(batch.events)
  const costs = dedupeByUuid(batch.costs)
  const { phantoms, services, usageGroups, costGroups } = batch
  return writeTransaction(db, 'transcript batch', async () => {
    for (const chunk of chunks(phantoms)) await db.run(deletePhantomsSql(chunk.length), chunk)
    for (const chunk of chunks(events)) await db.run(insertEventsSql(chunk.length), chunk.flat())
    for (const chunk of chunks(costs)) await db.run(insertEngineCostsSql(chunk.length), chunk.flat())
    if (usageGroups.length) await db.run(insertUsageGroupsSql(usageGroups.length), usageGroups.flat())
    if (costGroups.length) await db.run(insertCostGroupsSql(costGroups.length), costGroups.flat())
    if (services.length) await db.run(retypeServicesSql(services.length), [sessionId, ...services])
    // Appended rows refresh the session from their time on. Deleted phantoms,
    // cost lines and retyped services refresh all of it.
    await markDirty(db, markRowsDirtySql(events.map((row) => row[0] as string)))
    if (phantoms.length || costs.length || services.length) await markDirty(db, markDirtySql([sessionId]))
    await finish()
  })
}
