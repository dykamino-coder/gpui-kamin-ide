// Costs an engine reports itself for its conversations: `system/engine_cost`
// lines (shared/engine-accounting.ts; agy's status-line estimate), one row per
// line, so a conversation's rows add up to the engine's own total. The sweeper
// writes them in the same transaction as the line's other rows. Owner and
// soft-delete come from session_tokens at read time, like every other
// dashboard figure. The rollup is not involved: these rows are few (one per
// turn that changed the figure), and which table rows they replace is decided
// per (session, engine) when reading (dashboard/controllers/engine-spend.ts).

import type { DuckDBConnection } from '@duckdb/node-api'
import type { EngineFilter } from '../engine-filter'
import { rollupSource } from './rollup'
import type { SpendRow } from '../../dashboard/controllers/engine-spend'

export async function initEngineCostSchema(db: DuckDBConnection): Promise<void> {
  await db.run(`CREATE TABLE IF NOT EXISTS engine_costs (
    uuid TEXT PRIMARY KEY, session_id TEXT NOT NULL, timestamp TEXT NOT NULL,
    engine TEXT NOT NULL, cost_usd DOUBLE NOT NULL, estimated BOOLEAN NOT NULL
  )`)
  await db.run(`CREATE INDEX IF NOT EXISTS idx_engine_costs_session ON engine_costs(session_id)`)
}

/** Row: [uuid, session_id, timestamp, engine, cost_usd, estimated]. A line is
 *  never counted twice: a rescan of the file meets its uuid. */
export const insertEngineCostsSql = (rows: number): string => `
  INSERT INTO engine_costs (uuid, session_id, timestamp, engine, cost_usd, estimated)
  VALUES ${Array.from({ length: rows }, () => '(?, ?, ?, ?, ?, ?)').join(', ')}
  ON CONFLICT (uuid) DO NOTHING
`

const n = (v: unknown): number => Number(v ?? 0)
const owned = `JOIN session_tokens st ON st.session_id = c.session_id AND st.deleted = 0 AND COALESCE(st.user_name, '') != ''`
// The (session, engine) pairs whose cost the engine reported.
const reportedPairs = `(SELECT DISTINCT session_id, engine FROM engine_costs)`

async function rows(db: DuckDBConnection, sql: string, params: unknown[]): Promise<Record<string, unknown>[]> {
  return (await db.runAndReadAll(sql, params as never[])).getRowObjects()
}

export interface ReportedCost {
  key: string
  engine: string
  usd: number
  estimated: boolean
}

/** The engines' own figures by owner (`by: 'user'`) or by UTC hour
 *  (`YYYY-MM-DDTHH`) since `since` (ISO). */
export async function reportedCosts(
  db: DuckDBConnection,
  by: 'user' | 'hour',
  engine: EngineFilter = null,
  since: string | null = null,
): Promise<ReportedCost[]> {
  const key = by === 'user' ? 'st.user_name' : `strftime(date_trunc('hour', c.timestamp::TIMESTAMP), '%Y-%m-%dT%H')`
  const raw = await rows(
    db,
    `SELECT ${key} AS k, c.engine, SUM(c.cost_usd) AS usd, BOOL_OR(c.estimated) AS est
     FROM engine_costs c ${owned}
     WHERE (?::TEXT IS NULL OR c.engine = ?) AND (?::TEXT IS NULL OR c.timestamp::TIMESTAMP >= ?::TIMESTAMP)
     GROUP BY ALL`,
    [engine, engine, since, since],
  )
  return raw.map((r) => ({ key: String(r.k), engine: String(r.engine), usd: n(r.usd), estimated: Boolean(r.est) }))
}

export interface KeyedSpendRow extends SpendRow {
  key: string
  /** The engine reported its own cost for this row's session. */
  reported: boolean
}

const TOKENS = `SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
  SUM(cache_read_tokens) AS cache_read_tokens, SUM(cache_write_tokens) AS cache_write_tokens,
  SUM(cache_write_1h_tokens) AS cache_write_1h_tokens`

function spendRows(raw: Record<string, unknown>[]): KeyedSpendRow[] {
  return raw.map((r) => ({
    key: String(r.k),
    model: String(r.model),
    engine: String(r.engine),
    long_prompt: Boolean(r.long_prompt),
    long_context: Boolean(r.long_context),
    reported: Boolean(r.reported),
    input_tokens: n(r.input_tokens),
    output_tokens: n(r.output_tokens),
    cache_read_tokens: n(r.cache_read_tokens),
    cache_write_tokens: n(r.cache_write_tokens),
    cache_write_1h_tokens: n(r.cache_write_1h_tokens),
  }))
}

/** Table rows of the sessions an engine priced itself, by owner: what the
 *  per-user totals (stats_user_model) counted and the reported figure replaces. */
export async function reportedSessionRows(db: DuckDBConnection, engine: EngineFilter = null): Promise<KeyedSpendRow[]> {
  const raw = await rows(
    db,
    `SELECT r.u AS k, COALESCE(r.model, '') AS model, r.engine, r.long_prompt, r.long_context, TRUE AS reported, ${TOKENS}
     FROM ${rollupSource(engine)} r JOIN ${reportedPairs} p ON p.session_id = r.session_id AND p.engine = r.engine
     WHERE r.u IS NOT NULL AND r.u != '' AND r.assistant_msgs > 0 AND COALESCE(r.model, '') != ''
     GROUP BY ALL`,
    [],
  )
  return spendRows(raw)
}

/** Every table row since `since` (ISO) by UTC hour, flagged when its session's
 *  cost was reported by the engine. */
export async function hourlySpendRows(
  db: DuckDBConnection,
  since: string,
  engine: EngineFilter = null,
): Promise<KeyedSpendRow[]> {
  const raw = await rows(
    db,
    `SELECT strftime(date_trunc('hour', r.bucket), '%Y-%m-%dT%H') AS k, COALESCE(r.model, '') AS model, r.engine,
       r.long_prompt, r.long_context, p.session_id IS NOT NULL AS reported, ${TOKENS}
     FROM ${rollupSource(engine)} r LEFT JOIN ${reportedPairs} p ON p.session_id = r.session_id AND p.engine = r.engine
     WHERE r.u IS NOT NULL AND r.u != '' AND r.assistant_msgs > 0 AND COALESCE(r.model, '') != ''
       AND r.bucket >= ?::TIMESTAMP
     GROUP BY ALL`,
    [since],
  )
  return spendRows(raw)
}
