import type { DuckDBConnection } from '@duckdb/node-api'
import type { IndexedFilter } from './accounting-schema'
import { COLUMNS, DERIVED, rollupSelect, sessionLiveSelect } from './rollup-select'

/** Level-1 rows matching `l1Filter`; a drain's `sid IN (...)` list is served by the
 *  sid index (materialized, so callers' filters do not disable the index scan). */
const l1Rows = (l1Filter: string): string =>
  `(WITH l AS MATERIALIZED (SELECT * FROM stats_rollup WHERE ${l1Filter}) SELECT * FROM l)`

/** Sums of level-1 rows: a subset of a session's rows contributes on its own. */
const ADDITIVE = ['stats_user_model', 'stats_user_hour'] as const
/** Needs all of a session's active hours (the gap to the previous one). */
const PER_SESSION = ['stats_user_hour_sessions'] as const

/** Add (sign 1) or remove (sign -1) the contribution of the level-1 rows matching `l1Filter`. */
async function applyDerived(
  db: DuckDBConnection,
  l1Filter: string,
  sign: 1 | -1,
  tables: readonly (keyof typeof DERIVED)[],
): Promise<void> {
  const src = l1Rows(l1Filter)
  for (const table of tables) {
    const d = DERIVED[table]
    await db.run(`INSERT INTO ${table} ${d.select(src, sign)}
      ON CONFLICT (${d.keys}) DO UPDATE SET ${d.sums.map((c) => `${c} = ${c} + excluded.${c}`).join(', ')}`)
  }
}

/** Replace the level-1 rows matching `l1Filter` (and, together, the raw
 *  `parts` on the accounting view) at every level, as one delta. `sessionFilter`
 *  selects the whole sessions they belong to (the same rows unless a window). */
export async function replaceSessions(
  db: DuckDBConnection,
  parts: Array<{ filter: string; indexed?: IndexedFilter }>,
  l1Filter: string,
  sessionFilter = l1Filter,
): Promise<void> {
  await applyDerived(db, l1Filter, -1, ADDITIVE)
  await applyDerived(db, sessionFilter, -1, PER_SESSION)
  await db.run(`DELETE FROM stats_rollup WHERE ${l1Filter}`)
  for (const p of parts) await db.run(`INSERT INTO stats_rollup (${COLUMNS}) ${rollupSelect(p.filter, p.indexed)}`)
  await applyDerived(db, l1Filter, 1, ADDITIVE)
  await applyDerived(db, sessionFilter, 1, PER_SESSION)
  for (const table of Object.keys(DERIVED)) {
    const zero = table === 'stats_user_hour_sessions' ? 'n = 0' : 'events = 0'
    await db.run(`DELETE FROM ${table} WHERE ${zero}`)
  }
  await db.run(`DELETE FROM stats_session_live WHERE ${sessionFilter}`)
  await db.run(`INSERT INTO stats_session_live ${sessionLiveSelect(l1Rows(sessionFilter))}`)
}

/** Every level again from all events. A complete replacement needs neither
 *  subtraction of old contributions nor conflict handling. */
export async function rebuildSmallRollup(db: DuckDBConnection, empty: boolean): Promise<void> {
  if (empty) {
    // The probe included level 1. Clear any stale derived rows after a repair.
    const tables = ['stats_session_live', ...Object.keys(DERIVED)]
    await db.run(tables.map((table) => `DELETE FROM ${table}`).join('; '))
    return
  }
  const statements = [
    'DELETE FROM stats_rollup',
    `INSERT INTO stats_rollup (${COLUMNS}) ${rollupSelect()}`,
    'DELETE FROM stats_session_live',
    `INSERT INTO stats_session_live ${sessionLiveSelect('stats_rollup')}`,
  ]
  for (const [table, definition] of Object.entries(DERIVED)) {
    statements.push(`DELETE FROM ${table}`, `INSERT INTO ${table} ${definition.select('stats_rollup')}`)
  }
  await db.run(statements.join(';\n'))
}
