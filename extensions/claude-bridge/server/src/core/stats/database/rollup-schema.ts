import type { DuckDBConnection } from '@duckdb/node-api'
import { readProgress } from './rollup-build'
import { DERIVED, SESSION_SUMS, USER_HOUR_SUMS, USER_MODEL_SUMS } from './rollup-select'
import { rollupState } from './rollup-source'
import { initWindowSchema } from './rollup-window'

/** Bump to rebuild the rollup when its definition changes. */
export const ROLLUP_VERSION = '9'

async function setting(db: DuckDBConnection, key: string): Promise<string | null> {
  const row = (await db.runAndReadAll('SELECT value FROM settings WHERE key = ?', [key])).getRowObjects()[0] as
    { value: string } | undefined
  return row?.value ?? null
}
export const SET_SETTING = `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
export const TABLES = ['stats_rollup', 'stats_session_rollup', 'stats_session_live', ...Object.keys(DERIVED)]

/** Schema + version check. Runs at boot inside initSchema; cheap and idempotent. */
export async function initRollupSchema(db: DuckDBConnection): Promise<void> {
  const version = await setting(db, 'stats_rollup_version')
  if (version !== ROLLUP_VERSION) {
    for (const t of TABLES) await db.run(`DROP TABLE IF EXISTS ${t}`)
    await db.run(`DELETE FROM settings WHERE key IN ('stats_rollup_built', 'stats_rollup_progress')`)
    await db.run(SET_SETTING, ['stats_rollup_version', ROLLUP_VERSION])
  }
  const sums = (cs: readonly string[]) => cs.map((c) => `${c} BIGINT NOT NULL`).join(', ')
  await db.run(`CREATE TABLE IF NOT EXISTS stats_rollup (
    session_id TEXT NOT NULL, sid UBIGINT NOT NULL, u TEXT, live BOOLEAN NOT NULL, session_key TEXT NOT NULL, is_subagent INTEGER NOT NULL,
    bucket TIMESTAMP NOT NULL, model TEXT, engine TEXT NOT NULL, long_prompt BOOLEAN NOT NULL, long_context BOOLEAN NOT NULL, fast BOOLEAN NOT NULL,
    events BIGINT NOT NULL, user_msgs BIGINT NOT NULL, assistant_msgs BIGINT NOT NULL,
    input_tokens BIGINT NOT NULL, output_tokens BIGINT NOT NULL, cache_read_tokens BIGINT NOT NULL,
    cache_write_tokens BIGINT NOT NULL, cache_write_1h_tokens BIGINT NOT NULL, estimated_tokens BIGINT NOT NULL,
    first_ts TEXT NOT NULL, last_ts TEXT NOT NULL, last_ctx BIGINT, last_ctx_key STRUCT(t TEXT, u TEXT)
  )`)
  await db.run(`CREATE INDEX IF NOT EXISTS idx_stats_rollup_sid ON stats_rollup(sid)`)
  await db.run(`CREATE TABLE IF NOT EXISTS stats_session_live (
    session_id TEXT NOT NULL, sid UBIGINT NOT NULL, u TEXT NOT NULL, first_ts TEXT NOT NULL, last_ts TEXT NOT NULL,
    last_hour TIMESTAMP NOT NULL, ctx BIGINT, engines TEXT, ${sums(SESSION_SUMS)}, model TEXT
  )`)
  // The user's sessions list: a bare `u = ?` point lookup.
  await db.run(`CREATE INDEX IF NOT EXISTS idx_stats_session_live_u ON stats_session_live(u)`)
  await db.run(`CREATE TABLE IF NOT EXISTS stats_user_model (
    u TEXT NOT NULL, model TEXT NOT NULL, engine TEXT NOT NULL, long_prompt BOOLEAN NOT NULL, long_context BOOLEAN NOT NULL, fast BOOLEAN NOT NULL, ${sums(USER_MODEL_SUMS)},
    PRIMARY KEY (u, model, engine, long_prompt, long_context, fast)
  )`)
  await db.run(`CREATE TABLE IF NOT EXISTS stats_user_hour (
    u TEXT NOT NULL, hour TIMESTAMP NOT NULL, model TEXT NOT NULL, ${sums(USER_HOUR_SUMS)},
    PRIMARY KEY (u, hour, model)
  )`)
  await db.run(`CREATE TABLE IF NOT EXISTS stats_user_hour_sessions (
    u TEXT NOT NULL, hour TIMESTAMP NOT NULL, g INTEGER NOT NULL, n BIGINT NOT NULL,
    PRIMARY KEY (u, hour, g)
  )`)
  await db.run(`CREATE TABLE IF NOT EXISTS stats_rollup_dirty (session_id TEXT PRIMARY KEY)`)
  await initWindowSchema(db)
  rollupState.built = (await setting(db, 'stats_rollup_built')) === ROLLUP_VERSION
  rollupState.buildDone = readProgress(await setting(db, 'stats_rollup_progress'))
}

/** SQL + params that record sessions as dirty. Run it inside the caller's
 *  write transaction (or before the mutation) so a crash cannot lose it. */
export function markDirtySql(sessionIds: string[]): { sql: string; params: string[] } {
  const ids = [...new Set(sessionIds.filter(Boolean))]
  return {
    sql: `INSERT INTO stats_rollup_dirty (session_id) VALUES ${ids.map(() => '(?)').join(', ')} ON CONFLICT DO NOTHING`,
    params: ids,
  }
}
