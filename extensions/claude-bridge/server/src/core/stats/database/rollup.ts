// Incremental stats rollup — the dashboard reads aggregates, not raw events.
// The levels it keeps: rollup-select.ts.
//
// Maintenance is incremental, like a materialized view with delta updates:
// every writer that changes a session's events or owner records the session
// in the durable `stats_rollup_dirty` set (inside its own write transaction,
// or before the mutating statement). The drainer then, in one transaction per
// batch: subtracts the batch's old level-1 contribution from the level-3
// tables, replaces its level-1 rows from the accounting view, adds the new
// contribution back, and replaces its level-2 rows. Nothing else is touched.
// A crash leaves the mark, so the next boot repairs the session. The initial
// build over existing data runs once per database in the background in hash
// chunks, resumable via `settings`; until it completes readers compute the
// same rows inline.

import type { DuckDBConnection } from '@duckdb/node-api'
import { debugLog, infoLog, warnLog } from '../../logging'
import { registeredTimers } from '../../utils/registered-timers'
import type { IndexedFilter } from './accounting-schema'
import { type BuildBatch, BUILD_CHUNKS, planRollupBuild, saveBuildProgress } from './rollup-build'
import { rebuildSmallRollup, replaceSessions } from './rollup-replace'
import { markDirtySql, ROLLUP_VERSION, SET_SETTING, TABLES } from './rollup-schema'
import { rollupState } from './rollup-source'
import { rollupTransaction } from './rollup-transaction'
import {
  WINDOW_TABLE,
  l1SessionFilter,
  l1WindowFilter,
  pendingRollup,
  type Window,
  rawWindowFilter,
  widenWindows,
} from './rollup-window'
import { withStatsWrite } from './write-lock'

const { clearTimeout, setTimeout } = registeredTimers('core.stats.database.rollup')

/** Sessions per drain transaction (one write turn; ~5 s for 256 sessions on a 10 GB
 *  database, well under the write-lock head timeout; smaller batches cost more in total). */
const DRAIN_BATCH = 256
/** Sessions per raw read in a drain (an index-served IN list; see accountingEventsSelect). */
const RAW_GROUP = DRAIN_BATCH
let drainTimer: ReturnType<typeof setTimeout> | null = null
let draining: Promise<void> | null = null
let building: Promise<void> | null = null

/** Connection for the build and drains: the reserved pool slot, so request
 *  readers never queue behind a multi-second rollup statement. */
async function backgroundDb(): Promise<DuckDBConnection> {
  return (await import('./lifecycle')).getDbBackground()
}

/** Record dirty sessions in their own write turn and schedule a drain. */
export async function markRollupSessionsDirty(db: DuckDBConnection, sessionIds: string[]): Promise<void> {
  const { sql, params } = markDirtySql(sessionIds)
  if (params.length === 0) return
  await withStatsWrite(() => db.run(sql, params))
  scheduleRollupDrain()
}

/** Debounced drain: a burst of sweeper batches costs one recompute per session. */
export function scheduleRollupDrain(delayMs = 500): void {
  // Inline readers (before the build) already see the write.
  rollupState.revision++
  if (drainTimer) return
  drainTimer = setTimeout(() => {
    drainTimer = null
    void drainRollup().catch((err) => warnLog('[stats-rollup] drain failed', { error: String(err) }))
  }, delayMs)
  drainTimer.unref?.()
}

const quote = (s: string): string => `'${s.replace(/'/g, "''")}'`

/** Recompute every dirty session. Each batch is one write transaction. */
export async function drainRollup(getConn?: () => Promise<DuckDBConnection>): Promise<void> {
  if (draining) return draining
  // A fresh drain loop covers a pending debounced one.
  if (drainTimer) {
    clearTimeout(drainTimer)
    drainTimer = null
  }
  draining = (async () => {
    const db = await (getConn ?? backgroundDb)()
    for (;;) {
      const done = await withStatsWrite(async () => {
        const pending = await pendingRollup(db, DRAIN_BATCH)
        if ('windows' in pending) return !pending.windows.length || drainWindows(db, pending.windows)
        const ids = pending.whole
        const inList = `session_id IN (${ids.map((r) => quote(r.session_id)).join(', ')})`
        // Level 1+ carry the integer key as literals, so the sid index serves them.
        const sidList = `sid IN (${ids.map((r) => `${r.h}::UBIGINT`).join(', ')})`
        await rollupTransaction(db, 'drain', async () => {
          const proxy = (
            await db.runAndReadAll(`SELECT session_id, message_id FROM proxy_usage WHERE ${inList}`)
          ).getRowObjects() as Array<{ session_id: string; message_id: string }>
          const parts: Array<{ filter: string; indexed: IndexedFilter }> = []
          for (let i = 0; i < ids.length; i += RAW_GROUP) {
            const group = new Set(ids.slice(i, i + RAW_GROUP).map((r) => r.session_id))
            parts.push({
              filter: `session_id IN (${[...group].map(quote).join(', ')})`,
              indexed: { proxyMessageIds: proxy.filter((p) => group.has(p.session_id)).map((p) => p.message_id) },
            })
          }
          await replaceSessions(db, parts, sidList)
          await db.run(`DELETE FROM stats_rollup_dirty WHERE ${inList}`)
          // A whole recompute covers any window queued for the same sessions.
          await db.run(`DELETE FROM ${WINDOW_TABLE} WHERE ${inList}`)
        })
        rollupState.revision++
        // Windows queued for other sessions come next.
        return false
      })
      if (done) return
    }
  })().finally(() => {
    draining = null
  })
  return draining
}

/** One transaction over up to DRAIN_BATCH pending windows (see rollup-window.ts):
 *  only the buckets from each window's start are recomputed. Returns true when
 *  no further batch is needed. Runs under the stats write lock. */
async function drainWindows(db: DuckDBConnection, pending: Window[]): Promise<boolean> {
  const complete = await rollupTransaction(db, 'window', async () => {
    const { whole, settled } = await widenWindows(db, pending)
    if (whole.length) {
      // Picked up by the whole-session pass of the next round.
      const dirty = markDirtySql(whole)
      await db.run(dirty.sql, dirty.params)
    }
    if (settled.length) {
      const raw = rawWindowFilter(settled)
      const proxy = (
        await db.runAndReadAll(`SELECT message_id FROM proxy_usage WHERE ${raw}`)
      ).getRowObjects() as Array<{ message_id: string }>
      await replaceSessions(
        db,
        [{ filter: raw, indexed: { proxyMessageIds: proxy.map((p) => p.message_id) } }],
        l1WindowFilter(settled),
        l1SessionFilter(settled),
      )
      await db.run(
        `DELETE FROM ${WINDOW_TABLE} WHERE session_id IN (${settled.map((w) => quote(w.sessionId)).join(', ')})`,
      )
    }
    return pending.length < DRAIN_BATCH && whole.length === 0
  })
  rollupState.revision++
  return complete
}

/** One-time background build from existing events; resumable and idempotent. */
export function startRollupBuild(getConn?: () => Promise<DuckDBConnection>): Promise<void> {
  if (rollupState.built) {
    scheduleRollupDrain(0)
    return Promise.resolve()
  }
  building ??= (async () => {
    const db = await (getConn ?? backgroundDb)()
    const started = Date.now()
    const batches: BuildBatch[] = []
    do {
      await new Promise((r) => setImmediate(r))
      rollupState.buildDone = await withStatsWrite(() =>
        rollupTransaction(db, 'build', async () => {
          // Probe inside the first transaction so the empty shortcut cannot
          // miss events committed between planning and acquiring the write lock.
          if (!batches.length) {
            const plan = await planRollupBuild(db)
            rollupState.buildDone = plan.progress
            batches.push(...plan.batches)
          }
          const batch = batches.shift()
          // An older build may have its final checkpoint but no ready marker.
          if (!batch) {
            await db.run(SET_SETTING, ['stats_rollup_built', ROLLUP_VERSION])
            return BUILD_CHUNKS
          }
          if (batch.kind === 'partition') await replaceSessions(db, [{ filter: batch.events }], batch.stored)
          else await rebuildSmallRollup(db, batch.kind === 'empty')
          await saveBuildProgress(db, batch.done, ROLLUP_VERSION)
          return batch.done
        }),
      )
      rollupState.revision++
      debugLog('[stats-rollup] build progress', { done: rollupState.buildDone, of: BUILD_CHUNKS })
    } while (batches.length)
    rollupState.built = true
    rollupState.revision++
    infoLog('[stats-rollup] built', { ms: Date.now() - started })
    await drainRollup(getConn)
  })().finally(() => {
    building = null
  })
  return building
}

/** Drop the rollup and rebuild it in the background (bulk deletes, repairs). */
export async function resetStatsRollup(db: DuckDBConnection): Promise<void> {
  await withStatsWrite(async () => {
    await db.run(`DELETE FROM settings WHERE key IN ('stats_rollup_built', 'stats_rollup_progress')`)
    for (const t of TABLES.filter((t) => t !== 'stats_session_rollup')) await db.run(`DELETE FROM ${t}`)
  })
  rollupState.built = false
  rollupState.buildDone = 0
  rollupState.revision++
  void startRollupBuild().catch((err) => warnLog('[stats-rollup] rebuild failed', { error: String(err) }))
}
