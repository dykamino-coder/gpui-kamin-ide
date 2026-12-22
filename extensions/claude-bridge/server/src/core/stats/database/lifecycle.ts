// ============================================================================
// Database Lifecycle — DuckDB connection + one-time SQLite migration
// ============================================================================
//
// A pool of connections shares one DuckDB instance. Opening the pool and
// running schema migrations count as one operation until every slot is ready.
//
// First-boot migration: if proxy.db (SQLite) exists and proxy.duckdb
// doesn't, attach SQLite read-only and copy every table over. The
// SQLite file is then renamed to proxy.db.pre-duckdb-backup so a manual
// rollback path exists.

import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api'
import path from 'path'
import fs from 'fs'
import { migrateFromSqlite } from './legacy-migration'
import { initSchema } from './schema'
import { warnLog, debugLog, infoLog } from '../../logging'
import { insideStatsWrite, trackWriteCall, withStatsWrite } from './write-lock'
import { duckDbBudget } from './memory-budget'
import { registeredTimers } from '../../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.stats.database.lifecycle')
const DATA_DIR = path.join(process.cwd(), 'data')
const SQLITE_PATH = path.join(DATA_DIR, 'proxy.db')
const SQLITE_BACKUP_PATH = path.join(DATA_DIR, 'proxy.db.pre-duckdb-backup')
const DUCKDB_PATH = path.join(DATA_DIR, 'proxy.duckdb')
export function getDataDir(): string {
  return DATA_DIR
}
export function getDuckDbPath(): string {
  return DUCKDB_PATH
}
// Exclusive maintenance window.
//
// CHECKPOINT, retention and compaction need a point where NO other write
// transaction is open and no query runs on a connection about to be closed.
// Parking new getDb() callers alone is not that point: callers keep the handle
// they got (the sweeper holds one per worker for a whole file), and a query
// already in flight keeps running. So every connection handed out is a stable
// lease handle that (a) parks each call while a window is open, (b) counts
// calls in flight, and (c) resolves the CURRENT pool connection per call, so a
// handle held across a compaction reopen keeps working. A window is entered
// only after (1) taking the stats write lock — no BEGIN…COMMIT of ours is open
// — (2) closing admission, and (3) draining every in-flight call. If the drain
// does not finish in time the maintenance is abandoned, never forced.
let maintenanceGate: Promise<void> | null = null
let releaseMaintenance: (() => void) | null = null
let inFlight = 0
let drainWaiters: Array<() => void> = []

/** Begin a maintenance window — subsequent calls on any handle park until
 *  endMaintenance(). Prefer `withExclusiveDb`, which also drains. */
export function beginMaintenance(): void {
  if (maintenanceGate) throw new Error('Maintenance already in progress')
  maintenanceGate = new Promise<void>((resolve) => {
    releaseMaintenance = resolve
  })
}

/** End the maintenance window — unblocks parked callers. */
export function endMaintenance(): void {
  releaseMaintenance?.()
  maintenanceGate = null
  releaseMaintenance = null
}

/** Calls currently executing on pool connections (diagnostics/tests). */
export function dbCallsInFlight(): number {
  return inFlight
}

function callDone(): void {
  inFlight--
  if (inFlight === 0) for (const w of drainWaiters.splice(0)) w()
}

function waitDrained(timeoutMs: number): Promise<void> {
  if (inFlight === 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => {
      drainWaiters = drainWaiters.filter((w) => w !== done)
      reject(new Error(`DB maintenance: ${String(inFlight)} call(s) still running after ${String(timeoutMs)} ms`))
    }, timeoutMs)
    const done = (): void => {
      clearTimeout(t)
      resolve()
    }
    drainWaiters.push(done)
  })
}

/** Run `fn` with exclusive use of the database: no other write transaction of
 *  this process is open and no other call is executing or can start until it
 *  returns. `fn` receives a raw connection that bypasses the gate. */
export async function withExclusiveDb<T>(
  fn: (conn: DuckDBConnection, closePool: () => void) => Promise<T>,
  opts: { drainTimeoutMs?: number } = {},
): Promise<T> {
  return withDrainedPool(async () => fn(await getDbForMaintenance(), () => disconnectPool()), opts.drainTimeoutMs)
}

function withDrainedPool<T>(fn: () => Promise<T>, timeoutMs = 30_000): Promise<T> {
  return withStatsWrite(async () => {
    beginMaintenance()
    try {
      await waitDrained(timeoutMs)
      return await fn()
    } finally {
      endMaintenance()
    }
  })
}

// Connection pool size. DuckDB allows N independent connections to the
// same instance — each runs its own query in parallel (true CPU
// parallelism, no global lock). 8 matches the sweeper's worker pool so
// each parallel JSONL reader gets a dedicated connection (no cross-talk
// during bulk loads); endpoint queries share whichever conn round-robin
// hands them, which is fine because each endpoint's queries run
// sequentially on a single conn.
const POOL_SIZE = 8

let instance: DuckDBInstance | null = null
const pool: DuckDBConnection[] = []
let nextConn = 0
let initPromise: Promise<DuckDBConnection> | null = null

// Promise-returning connection methods that go through the lease.
const LEASED = new Set([
  'run',
  'runAndRead',
  'runAndReadAll',
  'runAndReadUntil',
  'stream',
  'streamAndRead',
  'streamAndReadAll',
  'streamAndReadUntil',
  'prepare',
  'extractStatements',
  'start',
  'startStream',
])
const handles: DuckDBConnection[] = []

function openPool(): Promise<DuckDBConnection> {
  if (!initPromise) {
    inFlight++
    initPromise = initDb().finally(callDone)
  }
  return initPromise
}

async function ensurePool(): Promise<void> {
  while (maintenanceGate) await maintenanceGate
  // A handle is stable across closes. Do not reopen a pool that shutdown
  // just drained while this acquisition was waiting for the initial schema.
  if (!pool.length) await openPool()
}

// Statements that write. Every one of them runs as (or inside) a turn of the
// single stats writer, whoever issues it — the guarantee no longer depends on
// each call site remembering to take the lock.
const WRITE_SQL =
  /^\s*(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(?:INSERT|UPDATE|DELETE|MERGE|UPSERT|REPLACE|CREATE|ALTER|DROP|TRUNCATE|BEGIN|COMMIT|ROLLBACK|CHECKPOINT|FORCE|VACUUM|COPY|ATTACH|DETACH|INSTALL|LOAD)\b/i

export function isWriteSql(sql: unknown): boolean {
  return typeof sql === 'string' && WRITE_SQL.test(sql)
}

async function leasedCall(index: number, method: string, args: unknown[]): Promise<unknown> {
  if (!insideStatsWrite() && isWriteSql(args[0])) {
    return withStatsWrite(() => leasedCall(index, method, args), { label: String(args[0]).trim().slice(0, 40) })
  }
  // Admission and incrementing inFlight must be in the same synchronous
  // turn. An unconditional await here would let maintenance slip between them.
  while (maintenanceGate || !pool.length) await (maintenanceGate ?? openPool())
  const conn = pool[index % pool.length] as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
  inFlight++
  const untrack = trackWriteCall(conn as unknown as { interrupt(): void })
  try {
    return await conn[method]!(...args)
  } finally {
    untrack()
    callDone()
  }
}

/** Stable lease handle for pool slot `index` (see the window comment above). */
function handle(index: number): DuckDBConnection {
  const slot = index % POOL_SIZE
  return (handles[slot] ??= new Proxy({} as DuckDBConnection, {
    get(_target, prop) {
      // Not a thenable: `await getDb()` must resolve to the handle itself.
      if (prop === 'then') return undefined
      if (typeof prop === 'string' && LEASED.has(prop)) {
        return (...args: unknown[]) => leasedCall(slot, prop, args)
      }
      const conn = pool[slot % (pool.length || 1)] as unknown as Record<string | symbol, unknown> | undefined
      const v = conn?.[prop]
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(conn) : v
    },
  }))
}

/** Round-robin connection acquisition. Each `await getDb()` returns the
 *  NEXT pool slot's lease handle. JS is single-threaded so two getDb()
 *  calls within the same microtask burst get distinct connections —
 *  safe to issue concurrent queries via Promise.all when each branch
 *  calls getDb() inside it.
 *
 *  IMPORTANT: do NOT share one returned connection across parallel
 *  awaits (e.g. `const db = await getDb(); await Promise.all([db.run...
 *  db.run...])` — that fires two queries on the same connection
 *  concurrently which DuckDB serialises and may error). Always call
 *  getDb() inside each parallel branch. */
export async function getDb(): Promise<DuckDBConnection> {
  await ensurePool()
  // The last slot is reserved for background rollup work (getDbBackground).
  return handle(nextConn++ % (POOL_SIZE - 1))
}

/** The reserved slot for long background statements (stats rollup build and
 *  drains): request readers on getDb() never queue behind them. */
export async function getDbBackground(): Promise<DuckDBConnection> {
  await ensurePool()
  return handle(POOL_SIZE - 1)
}

/** Eager initializer — call once during server startup. */
export async function initStatsDb(): Promise<DuckDBConnection> {
  return getDb()
}

/** Gate-EXEMPT connection accessor for the maintenance module itself. The
 *  compaction routine HOLDS the maintenance gate, so it can't call getDb()
 *  (that would await its own gate → deadlock). This bypasses the gate and
 *  (re-)inits the pool if needed. Do NOT use anywhere else. */
export async function getDbForMaintenance(): Promise<DuckDBConnection> {
  return pool[0] ?? openPool()
}

/** Get a SPECIFIC pool connection by index (0..POOL_SIZE-1). Used by
 *  worker pools (e.g. sweeper) that need a stable per-worker connection
 *  to avoid issuing concurrent queries against the same DuckDB conn —
 *  which DuckDB serialises and can error. Index is taken mod pool size. */
export async function getDbByIndex(idx: number): Promise<DuckDBConnection> {
  await ensurePool()
  return handle(idx)
}

async function initDb(): Promise<DuckDBConnection> {
  const pending: DuckDBConnection[] = []
  try {
    await prepareDb(pending)
    pool.push(...pending)
    return pool[0]!
  } catch (error) {
    disconnectPool(pending)
    throw error
  }
}

async function prepareDb(pending: DuckDBConnection[]): Promise<void> {
  fs.mkdirSync(DATA_DIR, { recursive: true })

  // Recover from a compaction interrupted by a crash BEFORE opening the pool
  // (may rename proxy.duckdb.next/.old back into place). Lazy import avoids a
  // cycle: maintenance imports lifecycle.
  try {
    const { recoverFromInterruptedCompaction } = await import('./maintenance')
    recoverFromInterruptedCompaction()
  } catch (err) {
    warnLog('[db-maint] boot recovery skipped', { error: String(err) })
  }

  // One-time migration: SQLite → DuckDB.
  if (fs.existsSync(SQLITE_PATH) && fs.statSync(SQLITE_PATH).size > 0 && !fs.existsSync(DUCKDB_PATH)) {
    debugLog('Migrating SQLite stats DB to DuckDB...', { sqlite: SQLITE_PATH, duckdb: DUCKDB_PATH })
    await migrateFromSqlite(SQLITE_PATH, SQLITE_BACKUP_PATH, DUCKDB_PATH)
  }

  // Single instance, multiple connections off it. We use `create` (not
  // `fromCache`) because compaction closes the instance and swaps the file
  // at this same path — a cached handle would come back closed/stale. We're
  // single-process and closeDb() fully drains the previous instance before a
  // reopen, so a fresh create never races a second live handle.
  // Explicit budget: DuckDB's defaults (80% of RAM, one thread per core)
  // ignore the V8 heap, Buffers and the CLI children sharing this process.
  const budget = duckDbBudget()
  instance = await DuckDBInstance.create(DUCKDB_PATH, { memory_limit: budget.memory_limit, threads: budget.threads })
  infoLog('DuckDB resource budget', { ...budget })
  for (let i = 0; i < POOL_SIZE; i++) {
    pending.push(await instance.connect())
  }
  // Schema migrations run on conn[0] only — the changes are visible to
  // every connection sharing the same DB file via DuckDB's catalog.
  await initSchema(pending[0]!)
  debugLog('DuckDB pool initialized', { size: POOL_SIZE, path: DUCKDB_PATH })
}

/** Shutdown shares the writer and drain barrier with compaction. An unused
 * pool must stay closed, so do not acquire a connection just to close it. */
export function closeDb(): Promise<void> {
  return withDrainedPool(async () => disconnectPool())
}

function disconnectPool(connections = pool): void {
  for (const c of connections) {
    try {
      c.disconnectSync?.()
    } catch (error) {
      warnLog('stats: pool disconnect failed', { error: String(error) })
    }
  }
  connections.length = 0
  try {
    instance?.closeSync?.()
  } catch (error) {
    warnLog('stats: pool instance close failed', { error: String(error) })
  }
  instance = null
  initPromise = null
  nextConn = 0
}
