// Derived increments of engine-reported conversation totals. Allocations tie
// each report to the usage it covers and that usage's request date. The sweeper
// commits costs, coverage and its checkpoint together; replay never edits JSONL.
// The owner comes from session_tokens at read time; a deleted chat's cost stays its owner's.

import type { DuckDBConnection } from '@duckdb/node-api'
import type { EngineFilter } from '../engine-filter'
import { rollupSource } from './rollup-source'
import { usageOwner } from './usage-owner'
import { OPENAI_LONG_CONTEXT_TOKENS } from '@kamin/bridge-contracts/openai-pricing'
import type { SpendRow } from '../../dashboard/controllers/engine-spend'

export async function initEngineCostSchema(db: DuckDBConnection): Promise<void> {
  await db.run(`CREATE TABLE IF NOT EXISTS engine_costs (
    uuid TEXT PRIMARY KEY, session_id TEXT NOT NULL, timestamp TEXT NOT NULL,
    engine TEXT NOT NULL, cost_usd DOUBLE NOT NULL, estimated BOOLEAN NOT NULL
  )`)
  await db.run(`CREATE INDEX IF NOT EXISTS idx_engine_costs_session ON engine_costs(session_id)`)
  await db.run(`CREATE TABLE IF NOT EXISTS engine_cost_allocations (
    cost_uuid TEXT NOT NULL, usage_uuid TEXT NOT NULL, session_id TEXT NOT NULL,
    timestamp TEXT NOT NULL, engine TEXT NOT NULL, cost_usd DOUBLE NOT NULL, estimated BOOLEAN NOT NULL,
    PRIMARY KEY (cost_uuid, usage_uuid)
  )`)
  await db.run(`CREATE INDEX IF NOT EXISTS idx_engine_cost_usage ON engine_cost_allocations(usage_uuid)`)
  await db.run(`CREATE TABLE IF NOT EXISTS engine_usage_groups (
    uuid TEXT PRIMARY KEY, session_id TEXT NOT NULL, group_id TEXT NOT NULL,
    timestamp TEXT NOT NULL, engine TEXT NOT NULL, tokens DOUBLE NOT NULL
  )`)
  await db.run(`CREATE TABLE IF NOT EXISTS engine_cost_groups (
    cost_uuid TEXT PRIMARY KEY, session_id TEXT NOT NULL, group_id TEXT NOT NULL,
    tokens DOUBLE NOT NULL, count BIGINT NOT NULL
  )`)
  // Coverage is a relational join: neither a checkpoint nor a late report
  // materializes an unbounded array of requests in one writer transaction.
  await db.run(`CREATE OR REPLACE VIEW engine_allocations AS
    SELECT * FROM engine_cost_allocations
    UNION ALL
    SELECT c.uuid, COALESCE(u.uuid, ''), c.session_id, COALESCE(u.timestamp, c.timestamp),
      c.engine, c.cost_usd * CASE WHEN g.tokens > 0 THEN u.tokens / g.tokens
        WHEN g.count > 0 THEN 1.0 / g.count ELSE 1 END, c.estimated
    FROM engine_costs c JOIN engine_cost_groups g ON g.cost_uuid = c.uuid
    LEFT JOIN engine_usage_groups u ON u.session_id = g.session_id AND u.group_id = g.group_id
      AND g.group_id != ''`)
}

/** Row: [uuid, session_id, timestamp, engine, cost_usd, estimated]. A line is
 *  never counted twice: a rescan of the file meets its uuid. */
export const insertEngineCostsSql = (rows: number): string => `
  INSERT INTO engine_costs (uuid, session_id, timestamp, engine, cost_usd, estimated)
  VALUES ${Array.from({ length: rows }, () => '(?, ?, ?, ?, ?, ?)').join(', ')}
  ON CONFLICT (uuid) DO UPDATE SET cost_usd = excluded.cost_usd, estimated = excluded.estimated
`

export const insertUsageGroupsSql = (rows: number): string => `
  INSERT INTO engine_usage_groups VALUES ${Array.from({ length: rows }, () => '(?, ?, ?, ?, ?, ?)').join(', ')}
  ON CONFLICT (uuid) DO NOTHING`
export const insertCostGroupsSql = (rows: number): string => `
  INSERT INTO engine_cost_groups VALUES ${Array.from({ length: rows }, () => '(?, ?, ?, ?, ?)').join(', ')}
  ON CONFLICT (cost_uuid) DO NOTHING`

const n = (v: unknown): number => Number(v ?? 0)
const owned = `JOIN session_tokens st ON st.session_id = c.session_id AND COALESCE(st.user_name, '') != ''`
// Exact usage records priced by an engine report, including a zero report.
const coveredUsage = `(SELECT DISTINCT usage_uuid FROM engine_allocations WHERE usage_uuid != '')`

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
  until: string | null = null,
): Promise<ReportedCost[]> {
  const key =
    by === 'user'
      ? 'st.user_name'
      : `strftime(time_bucket(INTERVAL '15 minutes', c.timestamp::TIMESTAMP), '%Y-%m-%dT%H:%M')`
  const raw = await rows(
    db,
    `SELECT ${key} AS k, c.engine, SUM(c.cost_usd) AS usd, BOOL_OR(c.estimated) AS est
     FROM engine_allocations c ${owned}
     WHERE (?::TEXT IS NULL OR c.engine = ?) AND (?::TEXT IS NULL OR c.timestamp::TIMESTAMP >= ?::TIMESTAMP)
       AND (?::TEXT IS NULL OR c.timestamp::TIMESTAMP < ?::TIMESTAMP)
     GROUP BY ALL`,
    [engine, engine, since, since, until, until],
  )
  return raw.map((r) => ({ key: String(r.k), engine: String(r.engine), usd: n(r.usd), estimated: Boolean(r.est) }))
}

export interface KeyedSpendRow extends Required<SpendRow> {
  key: string
  /** The engine reported its own cost for this row's session. */
  reported: boolean
}

const context = '(COALESCE(r.input_tokens,0) + COALESCE(r.cache_read_tokens,0) + COALESCE(r.cache_write_tokens,0))'
const TOKENS = `SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
  SUM(cache_read_tokens) AS cache_read_tokens, SUM(cache_write_tokens) AS cache_write_tokens,
  SUM(cache_write_1h_tokens) AS cache_write_1h_tokens`
const ESTIMATED = `SUM(CASE WHEN r.model_estimated
  THEN ${context} + COALESCE(r.output_tokens,0) ELSE 0 END) AS estimated_tokens`

export function spendRows(raw: Record<string, unknown>[]): KeyedSpendRow[] {
  return raw.map((r) => ({
    key: String(r.k),
    model: String(r.model),
    engine: String(r.engine),
    long_prompt: Boolean(r.long_prompt),
    long_context: Boolean(r.long_context),
    fast: Boolean(r.fast),
    reported: Boolean(r.reported),
    input_tokens: n(r.input_tokens),
    output_tokens: n(r.output_tokens),
    cache_read_tokens: n(r.cache_read_tokens),
    cache_write_tokens: n(r.cache_write_tokens),
    cache_write_1h_tokens: n(r.cache_write_1h_tokens),
    estimated_tokens: n(r.estimated_tokens),
  }))
}

/** Table rows of the sessions an engine priced itself, by owner: what the
 *  per-user totals (stats_user_model) counted and the reported figure replaces. */
export async function reportedSessionRows(db: DuckDBConnection, engine: EngineFilter = null): Promise<KeyedSpendRow[]> {
  const raw = await rows(
    db,
    `SELECT st.user_name AS k, COALESCE(r.model, '') AS model, r.engine,
       (${context} > 100000) AS long_prompt,
       (${context} > ${OPENAI_LONG_CONTEXT_TOKENS}) AS long_context, r.fast,
       TRUE AS reported, ${TOKENS}, ${ESTIMATED}
     FROM jsonl_accounting_events r JOIN ${coveredUsage} p ON p.usage_uuid = r.uuid
     JOIN session_tokens st ON st.session_id = ${usageOwner('r')}
     WHERE COALESCE(st.user_name, '') != '' AND (?::TEXT IS NULL OR r.engine = ?)
     GROUP BY ALL`,
    [engine, engine],
  )
  return spendRows(raw)
}

/** What the agents of these chats used, by chat (their transcripts are theirs, not the chat's).
 *  Only usage that counts to the chat's owner, as in the per-user totals. */
export async function agentSpendRows(db: DuckDBConnection, chats: readonly string[]): Promise<KeyedSpendRow[]> {
  const raw = await rows(
    db,
    `SELECT r.session_key AS k, COALESCE(r.model, '') AS model, r.engine, r.long_prompt, r.long_context, r.fast,
       FALSE AS reported, ${TOKENS}, SUM(estimated_tokens) AS estimated_tokens
     FROM stats_rollup r
     WHERE r.session_id != r.session_key AND COALESCE(r.u, '') != '' AND r.session_key IN (${chats.map(() => '?').join(', ')})
     GROUP BY ALL ORDER BY ALL`,
    [...chats],
  )
  return spendRows(raw)
}

/** Every table row since `since` (ISO) by UTC hour, flagged when its session's
 *  cost was reported by the engine. */
export async function hourlySpendRows(
  db: DuckDBConnection,
  since: string,
  engine: EngineFilter = null,
  until: string | null = null,
): Promise<KeyedSpendRow[]> {
  const raw = await rows(
    db,
    `SELECT strftime(time_bucket(INTERVAL '15 minutes', r.bucket), '%Y-%m-%dT%H:%M') AS k, COALESCE(r.model, '') AS model, r.engine,
       r.long_prompt, r.long_context, r.fast, FALSE AS reported, ${TOKENS}, SUM(estimated_tokens) AS estimated_tokens
     FROM ${rollupSource(engine)} r
     WHERE COALESCE(r.u, '') != '' AND r.bucket >= ?::TIMESTAMP
       AND (?::TEXT IS NULL OR r.bucket < ?::TIMESTAMP)
     GROUP BY ALL
     UNION ALL
     SELECT strftime(time_bucket(INTERVAL '15 minutes', r.timestamp::TIMESTAMP), '%Y-%m-%dT%H:%M') AS k,
       COALESCE(r.model, '') AS model, r.engine,
       (${context} > 100000) AS long_prompt,
       (${context} > ${OPENAI_LONG_CONTEXT_TOKENS}) AS long_context, r.fast,
       FALSE AS reported, ${[TOKENS, ESTIMATED].join(', ').replaceAll('SUM(', '-SUM(')}
     FROM jsonl_accounting_events r JOIN ${coveredUsage} p ON p.usage_uuid = r.uuid
     JOIN session_tokens st ON st.session_id = ${usageOwner('r')}
     WHERE COALESCE(st.user_name, '') != '' AND (?::TEXT IS NULL OR r.engine = ?)
       AND r.timestamp::TIMESTAMP >= ?::TIMESTAMP AND (?::TEXT IS NULL OR r.timestamp::TIMESTAMP < ?::TIMESTAMP)
     GROUP BY ALL`,
    [since, until, until, engine, engine, since, until, until],
  )
  return spendRows(raw)
}
