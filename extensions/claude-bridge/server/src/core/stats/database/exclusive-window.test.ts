// Тянет logging → потоковый прокси → @peculiar/x509 → tsyringe (нужен reflect).
import 'reflect-metadata'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

/**
 * INC-2026-0078: CHECKPOINT / retention / compaction run only in an exclusive
 * window — after the write lock, with admission closed and every in-flight
 * call drained — and connection handles survive the compaction reopen.
 * Real DuckDB in an isolated temp data directory.
 */

let dir = ''
/** Rows that make the compaction copy exceed a 12 MB memory limit. */
const OOM_ROWS = 350_000
type Lifecycle = typeof import('./lifecycle')
type Maintenance = typeof import('./maintenance')
type WriteLock = typeof import('./write-lock')
let lc: Lifecycle
let maint: Maintenance
let lock: WriteLock
let compactionCase: Promise<void> | undefined

// A timed-out Vitest callback keeps running. Drain the complete case, including
// its retry and spy cleanup, before the next case reuses this database.
afterEach(async () => {
  try {
    await compactionCase
  } finally {
    compactionCase = undefined
  }
}, 60_000)

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'inc-0078-db-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.resetModules()
  lc = await import('./lifecycle')
  maint = await import('./maintenance')
  lock = await import('./write-lock')
  await lc.initStatsDb()
  const db = await lc.getDb()
  await db.run(`CREATE TABLE IF NOT EXISTS t_probe (id INTEGER PRIMARY KEY, v TEXT)`)
})

afterAll(async () => {
  await lc.closeDb()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('exclusive DB maintenance window', () => {
  it('waits for a call already in flight before entering', async () => {
    const h = await lc.getDbByIndex(2)
    const order: string[] = []
    const slow = h.runAndReadAll(`SELECT count(*) FROM range(150000000)`).then(() => order.push('query'))
    await sleep(5)
    expect(lc.dbCallsInFlight()).toBeGreaterThan(0)
    await lc.withExclusiveDb(async () => {
      order.push('window')
    })
    await slow
    expect(order).toEqual(['query', 'window'])
  })

  it('parks calls started during the window until it ends', async () => {
    const h = await lc.getDbByIndex(5)
    const order: string[] = []
    let parked: Promise<unknown> | null = null
    await lc.withExclusiveDb(async (raw) => {
      parked = h.run(`INSERT INTO t_probe VALUES (1, 'a')`).then(() => order.push('call'))
      await sleep(50)
      order.push('window-end')
      await raw.run(`SELECT 1`)
    })
    await parked
    expect(order).toEqual(['window-end', 'call'])
  })

  it('never checkpoints inside an open write transaction of this process', async () => {
    const h = await lc.getDbByIndex(1)
    // A sweeper-shaped multi-statement transaction, mid-flight.
    const tx = lock.withStatsWrite(async () => {
      await h.run('BEGIN')
      await h.run(`INSERT INTO t_probe VALUES (10, 'x')`)
      await sleep(100)
      await h.run(`INSERT INTO t_probe VALUES (11, 'y')`)
      await h.run('COMMIT')
    })
    await sleep(10)
    await expect(lc.withExclusiveDb((raw) => raw.run('CHECKPOINT'))).resolves.toBeDefined()
    await tx
    const n = (await h.runAndReadAll(`SELECT count(*) AS n FROM t_probe WHERE id IN (10, 11)`)).getRowObjects()[0] as {
      n: bigint
    }
    expect(Number(n.n)).toBe(2)
  })

  it('decides about compaction without reading the tables', async () => {
    const raw = await lc.getDbForMaintenance()
    const db = await lc.getDb()
    await db.run(`INSERT INTO t_probe VALUES (15, 'text')`)
    const { fileMB, freeBlockRatio } = await (await import('./size')).dbSize()
    expect(await (await import('./size')).dbDiag()).toMatchObject({ fileMB, freeBlockRatio })

    const statements: string[] = []
    const read = Object.getPrototypeOf(raw).runAndReadAll
    const spy = vi.spyOn(Object.getPrototypeOf(raw), 'runAndReadAll').mockImplementation(function (
      this: unknown,
      ...args: unknown[]
    ) {
      statements.push(String(args[0]))
      return read.apply(this, args)
    })
    try {
      await maint.maintenanceTick()
    } finally {
      spy.mockRestore()
    }
    expect(statements).toContain('PRAGMA database_size')
    expect(statements.filter((sql) => sql.includes('strlen('))).toEqual([])
  })

  it('keeps handles held across a compaction usable and the data intact', async () => {
    const held = await lc.getDbByIndex(3)
    await held.run(`INSERT INTO t_probe VALUES (20, 'before')`)
    const r = await maint.compactDatabase()
    expect(r.ok).toBe(true)
    await held.run(`INSERT INTO t_probe VALUES (21, 'after')`)
    const rows = (await held.runAndReadAll(`SELECT id FROM t_probe WHERE id >= 20 ORDER BY id`)).getRowObjects()
    expect(rows.map((x) => Number((x as { id: number }).id))).toEqual([20, 21])
  })

  it.each(['COPY FROM DATABASE', 'DETACH clean'])('releases the temporary database when %s fails', (step) => {
    compactionCase = checkFailedCompaction(step)
    return compactionCase
  })

  async function checkFailedCompaction(step: string) {
    const handle = await lc.getDb()
    const id = step === 'DETACH clean' ? 31 : 30
    await handle.run("INSERT INTO t_probe VALUES (?, 'retain')", [id])
    const raw = await lc.getDbForMaintenance()
    const run = raw.run.bind(raw)
    const error = 'IO Error: synthetic failure'
    const spy = vi.spyOn(raw, 'run').mockImplementation(async (sql, ...args) => {
      if (sql.startsWith(step)) throw new Error(error)
      return run(sql, ...args)
    })
    try {
      expect(await maint.compactDatabase()).toMatchObject({ ok: false, error })
    } finally {
      spy.mockRestore()
    }

    const retried = await maint.compactDatabase()
    expect(retried.ok, retried.error).toBe(true)
    const rows = (await handle.runAndReadAll('SELECT id FROM t_probe WHERE id = ?', [id])).getRowObjects()
    expect(rows).toHaveLength(1)
  }

  // Three full copies of OOM_ROWS on one DuckDB thread (fill, failed copy,
  // retried copy): 4.5 s on an idle machine, past the default 5 s on a loaded
  // machine. The budget follows the work, not the default.
  it(
    'can compact again after DuckDB runs out of memory while copying',
    { timeout: 10_000 + OOM_ROWS / 10 },
    async () => {
      const raw = await lc.getDbForMaintenance()
      const limits = (
        await raw.runAndReadAll(
          "SELECT current_setting('memory_limit') AS memory, current_setting('threads') AS threads",
        )
      ).getRowObjects()[0] as { memory: string; threads: bigint }
      await raw.run('SET threads = 1')
      await raw.run(`CREATE TABLE oom_probe AS SELECT i, sha256(i::VARCHAR) AS key FROM range(${OOM_ROWS}) AS t(i)`)
      await raw.run('CREATE UNIQUE INDEX oom_probe_key ON oom_probe(key)')
      await raw.run('CHECKPOINT')
      await raw.run("SET max_temp_directory_size = '0B'")
      await raw.run("SET memory_limit = '12MB'")
      try {
        const failed = await maint.compactDatabase()
        expect(failed.ok).toBe(false)
        expect(failed.error).toMatch(/out of memory/i)
      } finally {
        await raw.run(`SET memory_limit = '${limits.memory}'`)
        await raw.run('RESET max_temp_directory_size')
        await raw.run(`SET threads = ${limits.threads}`)
      }

      const retried = await maint.compactDatabase()
      expect(retried.ok, retried.error).toBe(true)
      const db = await lc.getDb()
      const n = (await db.runAndReadAll('SELECT count(*) AS n FROM oom_probe')).getRowObjects()[0]?.n
      expect(Number(n)).toBe(OOM_ROWS)
      await db.run('DROP TABLE oom_probe')
    },
  )

  it('abandons maintenance instead of forcing it when a call never drains', async () => {
    const h = await lc.getDbByIndex(4)
    const slow = h.runAndReadAll(`SELECT count(*) FROM range(400000000)`)
    await sleep(5)
    await expect(lc.withExclusiveDb(async () => 'ran', { drainTimeoutMs: 20 })).rejects.toThrow(/still running/)
    await slow
  })
})

describe('DuckDB resource budget', () => {
  it('derives a bounded memory limit and thread count, with overrides', async () => {
    const { duckDbBudget } = await import('./memory-budget')
    const allocator = { allocator_background_threads: 'true' }
    expect(duckDbBudget({}, 8 * 1024 ** 3, 8)).toEqual({ memory_limit: '1228MB', threads: '4', ...allocator })
    expect(duckDbBudget({}, 1024 ** 3, 1)).toEqual({ memory_limit: '256MB', threads: '1', ...allocator })
    expect(duckDbBudget({}, 64 * 1024 ** 3, 32)).toEqual({ memory_limit: '2048MB', threads: '4', ...allocator })
    expect(duckDbBudget({ OCB_DUCKDB_MEMORY_LIMIT: '3GB', OCB_DUCKDB_THREADS: '2' }, 1024 ** 3, 8)).toEqual({
      memory_limit: '3GB',
      threads: '2',
      ...allocator,
    })
  })

  it('opens the database with the allocator thread that returns freed memory', async () => {
    const db = await lc.getDb()
    const result = await db.runAndReadAll(`SELECT current_setting('allocator_background_threads') AS enabled`)
    expect(result.getRowObjects()).toEqual([{ enabled: true }])
  })
})
