// ============================================================================
// DuckDB maintenance — diagnostics, retention, and safe in-process compaction.
// ============================================================================
//
// The server holds an exclusive lock on proxy.duckdb, so maintenance CANNOT
// run from a second process (verified: even a READ_ONLY attach fails with a
// conflicting-lock error). Everything here runs on the server's own pool via
// the lifecycle gate.
//
// Background: DuckDB never shrinks its file below the high-water mark on its
// own — deleted/updated row versions are only reclaimed on CHECKPOINT, and
// even then the file's max size persists. Historic churn (the sweeper's
// unconditional per-row UPDATE, now fixed) inflated proxy.duckdb to ~1.7 GB.
// Retention + CHECKPOINT stops growth; a full COPY-FROM-DATABASE rewrite is
// the only way to reclaim the existing high-water mark.

import fs from 'fs'
import { getDb, getDbForMaintenance, withExclusiveDb, getDuckDbPath } from './lifecycle'
import {
  compactionFiles,
  compareCopy,
  putOriginalBack,
  removeHalfCopy,
  removeQuietly,
  swapIn,
} from './compaction-files'
import { infoLog, warnLog, errorLog } from '../../logging'
import { pruneRequestsDedupeBackup } from './requests-dedupe'
import { dbSize, num } from './size'
import { registeredTimers } from '../../utils/registered-timers'

const { clearInterval, setInterval, setTimeout } = registeredTimers('core.stats.database.maintenance')
// Retention windows. Only tables whose old rows are provably never re-read are
// aged out (see the DB audit): otel_events (dashboard reads only the most
// recent ~50 + by-id) and api_errors (timeseries capped at 30d, recent capped
// at 500). otel_metrics powers full-history cost/token summaries, so it is NOT
// aged out here — that would silently change historical totals.
const OTEL_EVENTS_RETENTION_DAYS = Number(process.env.OCB_OTEL_EVENTS_DAYS || 30)
const API_ERRORS_RETENTION_DAYS = Number(process.env.OCB_API_ERRORS_DAYS || 90)
/** Nightly retention: delete provably-unread old rows, then CHECKPOINT to
 *  release their blocks for reuse (stops growth without a full rewrite). */
export async function runRetention(): Promise<{ otelEventsDeleted: number; apiErrorsDeleted: number }> {
  // DELETE + CHECKPOINT need a point with no other write transaction open.
  return withExclusiveDb((db) => retentionOn(db))
}

async function retentionOn(
  db: Awaited<ReturnType<typeof getDb>>,
): Promise<{ otelEventsDeleted: number; apiErrorsDeleted: number }> {
  const otelCut = new Date(Date.now() - OTEL_EVENTS_RETENTION_DAYS * 86400_000).toISOString()
  const errCut = new Date(Date.now() - API_ERRORS_RETENTION_DAYS * 86400_000).toISOString()

  // Count-then-delete per table (DuckDB's run() doesn't surface affected-row
  // counts uniformly). `table` is a fixed literal below, never user input.
  const ageOut = async (table: string, tsCol: string, cut: string): Promise<number> => {
    try {
      const before = (
        await db.runAndReadAll(`SELECT COUNT(*) AS n FROM "${table}" WHERE "${tsCol}" < ?`, [cut])
      ).getRowObjects()[0] as { n: unknown }
      const n = num(before.n)
      if (n > 0) await db.run(`DELETE FROM "${table}" WHERE "${tsCol}" < ?`, [cut])
      return n
    } catch (err) {
      warnLog('[db-maint] retention delete failed', { table, error: String(err) })
      return 0
    }
  }

  const otelEventsDeleted = await ageOut('otel_events', 'timestamp', otelCut)
  const apiErrorsDeleted = await ageOut('api_errors', 'timestamp', errCut)

  if (otelEventsDeleted + apiErrorsDeleted > 0) {
    try {
      await db.run(`CHECKPOINT`)
    } catch (err) {
      warnLog('[db-maint] checkpoint failed', { error: String(err) })
    }
  }
  infoLog('[db-maint] retention complete', { otelEventsDeleted, apiErrorsDeleted })
  return { otelEventsDeleted, apiErrorsDeleted }
}

// ── Safe in-process compaction (rewrite + atomic swap) ─────────────────────

let compacting = false

export interface CompactResult {
  ok: boolean
  beforeMB: number
  afterMB: number
  error?: string
}

/**
 * Rewrite proxy.duckdb into a fresh file (dropping dead row versions + index
 * bloat), then atomically swap it in. Blocks new DB work for the duration via
 * the lifecycle maintenance gate. Safe to call while the server is up; refuses
 * to run concurrently with itself.
 */
export async function compactDatabase(): Promise<CompactResult> {
  if (compacting) return { ok: false, beforeMB: 0, afterMB: 0, error: 'Compaction already running' }
  compacting = true
  const p = compactionFiles(getDuckDbPath())
  const beforeMB = (() => {
    try {
      return Math.round(fs.statSync(p.main).size / 1048576)
    } catch (error) {
      warnLog('stats: pre-compaction size read failed', { error: String(error) })
      return 0
    }
  })()

  try {
    // Exclusive window: the stats write lock is held (no BEGIN…COMMIT of ours
    // is open), new calls are parked and every in-flight call has finished —
    // a fixed sleep cannot prove that, and CHECKPOINT/close/swap under a live
    // writer is exactly what failed in production.
    return await withExclusiveDb(async (conn, closePool) => {
      // 1. Produce the compacted copy (original untouched).
      removeHalfCopy(p.main)
      await conn.run(`CHECKPOINT`)
      const esc = (s: string) => s.replace(/'/g, "''")
      const cat = (await conn.runAndReadAll(`SELECT current_catalog() AS c`)).getRowObjects()[0] as { c: unknown }
      await conn.run(`ATTACH '${esc(p.tmp)}' AS clean`)
      let detachFailure: { error: unknown } | undefined
      try {
        await conn.run(`COPY FROM DATABASE "${String(cat.c)}" TO clean`)
        await compareCopy(conn, String(cat.c), 'clean')
      } finally {
        // Unlinking the scratch file does not release DuckDB's attachment.
        // Release it before the failure handler removes the file.
        try {
          await conn.run('DETACH clean')
        } catch (error) {
          closePool()
          detachFailure = { error }
        }
      }
      if (detachFailure) throw detachFailure.error

      // 2. Close the pool → releases the OS lock on proxy.duckdb. Lease handles
      //    held by other modules resolve to the reopened pool afterwards.
      closePool()

      // 3. Swap the files, then reopen: opening reads the new file and puts
      //    the original back when that fails (compaction-files.ts).
      swapIn(p.main)
      await getDbForMaintenance()
      if (fs.existsSync(p.rejected)) {
        removeQuietly(p.rejected) // a copy nothing was written to
        throw new Error('The compacted database did not open; the original is back')
      }
      const afterMB = (() => {
        try {
          return Math.round(fs.statSync(p.main).size / 1048576)
        } catch (error) {
          warnLog('stats: post-compaction size read failed', { error: String(error) })
          return 0
        }
      })()
      infoLog('[db-maint] compaction complete', { beforeMB, afterMB })
      return { ok: true, beforeMB, afterMB }
    })
  } catch (err) {
    errorLog('[db-maint] compaction FAILED — rolling back', { error: String(err) })
    // Roll back: restore the original if the swap didn't complete.
    try {
      if (!fs.existsSync(p.main)) putOriginalBack(p.main)
    } catch (e) {
      errorLog('[db-maint] rollback rename failed', { error: String(e) })
    }
    removeHalfCopy(p.main)
    removeQuietly(p.next)
    // Make sure the pool is usable again.
    try {
      await getDbForMaintenance()
    } catch (error) {
      warnLog('stats: database reopen after compaction failure failed', { error: String(error) })
    }
    return { ok: false, beforeMB, afterMB: beforeMB, error: err instanceof Error ? err.message : String(err) }
  } finally {
    compacting = false
  }
}

// ── Scheduler ──────────────────────────────────────────────────────────────

// Auto-compact when the file exceeds this AND has meaningful free-block
// fragmentation. Default 512 MB — well above a healthy steady-state size but
// far below the 1.7 GB the churn bug produced.
const COMPACT_THRESHOLD_MB = Number(process.env.OCB_DB_COMPACT_MB || 512)
// Above this size an active server is warned about, but NOT compacted: the COPY
// of a multi-GB file holds the exclusive window for minutes, and doing that
// under live sessions stalled every writer (and used to race them). The file is
// compacted at the next idle tick instead. Default 2 GB.
const COMPACT_HARD_MB = Number(process.env.OCB_DB_COMPACT_HARD_MB || 2048)
const MAINT_INTERVAL_MS = Number(process.env.OCB_DB_MAINT_INTERVAL_MS || 60 * 60_000) // hourly
let maintTimer: ReturnType<typeof setInterval> | null = null
let lastRetentionDay = ''

/** True when no PTY session is mid-work — a safe window to compact. */
async function serverIsIdle(): Promise<boolean> {
  try {
    const { getAllSessions } = await import('../../pty/session-manager')
    return getAllSessions().every((s) => s.state !== 'running')
  } catch (error) {
    warnLog('stats: idle session check failed', { error: String(error) })
    return true
  }
}

/** One scheduled pass (exported for tests). */
export async function maintenanceTick(): Promise<void> {
  try {
    // Retention once per calendar day (UTC).
    const today = new Date().toISOString().slice(0, 10)
    if (today !== lastRetentionDay) {
      lastRetentionDay = today
      await pruneRequestsDedupeBackup().catch(() => errorLog('[db-maint] requests dedupe backup cleanup failed'))
      await runRetention()
    }

    // Hourly CHECKPOINT regardless of deletions. DuckDB only reclaims dead row
    // versions (from request-log churn) into REUSABLE free blocks on CHECKPOINT;
    // without a periodic one the previous logic checkpointed only when the daily
    // retention pass deleted rows, so during a full day of active use the file's
    // high-water mark climbed unbounded (observed: 8.3 GB before an overnight
    // idle compaction reclaimed it to ~67 MB). A plain CHECKPOINT is cheap and
    // caps that growth by letting new versions reuse freed space in-file.
    try {
      // Only inside the exclusive window: "Cannot CHECKPOINT: there are other
      // write transactions active" was this call racing live writers.
      await withExclusiveDb((db) => db.run(`CHECKPOINT`))
    } catch (err) {
      warnLog('[db-maint] periodic checkpoint failed', { error: String(err) })
    }

    // Compaction (shrinks the file below its high-water mark) only when no
    // session is running: it holds the exclusive window for the whole COPY.
    const diag = await dbSize()
    const fragmented = diag.freeBlockRatio === null || diag.freeBlockRatio > 0.2
    const overHardCeiling = diag.fileMB >= COMPACT_HARD_MB
    if (diag.fileMB >= COMPACT_THRESHOLD_MB && (fragmented || overHardCeiling)) {
      if (await serverIsIdle()) {
        infoLog('[db-maint] compacting', {
          fileMB: diag.fileMB,
          freeBlockRatio: diag.freeBlockRatio,
          hardCeiling: overHardCeiling,
        })
        await compactDatabase()
      } else if (overHardCeiling) {
        warnLog('[db-maint] file over the hard ceiling; compaction deferred until no session is running', {
          fileMB: diag.fileMB,
        })
      }
    }
  } catch (err) {
    warnLog('[db-maint] tick failed', { error: String(err) })
  }
}

export function startDbMaintenance(): void {
  if (maintTimer) clearInterval(maintTimer)
  // First tick after a short delay so it doesn't pile onto boot.
  setTimeout(() => {
    void maintenanceTick()
  }, 60_000)
  maintTimer = setInterval(() => {
    void maintenanceTick()
  }, MAINT_INTERVAL_MS)
  infoLog('[db-maint] scheduler started', { intervalMs: MAINT_INTERVAL_MS, thresholdMB: COMPACT_THRESHOLD_MB })
}
