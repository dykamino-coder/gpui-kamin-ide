import { DuckDBInstance } from '@duckdb/node-api'
import { expect, it } from 'vitest'
import { BUILD_CHUNKS, planRollupBuild, saveBuildProgress } from './rollup-build'

it('uses a single checkpoint for small fresh builds and preserves partial checkpoints', async () => {
  const instance = await DuckDBInstance.create(':memory:', { threads: '1', memory_limit: '256MB' })
  const db = await instance.connect()
  try {
    const tables = ['jsonl_events', 'proxy_usage', 'stats_rollup']
    for (const table of tables) await db.run(`CREATE TABLE ${table}(id INTEGER)`)
    await db.run('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    const plan = async (progress: number) => {
      await db.run("INSERT OR REPLACE INTO settings VALUES ('stats_rollup_progress', ?)", [String(progress)])
      return (await planRollupBuild(db)).batches
    }
    const whole = [{ kind: 'whole', done: BUILD_CHUNKS }]
    expect(await planRollupBuild(db)).toEqual({ progress: 0, batches: [{ kind: 'empty', done: BUILD_CHUNKS }] })
    expect(await plan(0)).toEqual(whole)
    expect(await plan(BUILD_CHUNKS)).toEqual([])
    for (const invalid of [Number.NaN, -Infinity, -1, 1.5, BUILD_CHUNKS + 1]) {
      expect(await plan(invalid)).toEqual(whole)
    }
    expect(await plan(3)).toEqual([
      {
        kind: 'partition',
        events: 'hash(session_id) % 32 BETWEEN 3 AND 31',
        stored: 'sid % 32 BETWEEN 3 AND 31',
        done: 32,
      },
    ])
    for (const table of tables) {
      await db.run(`INSERT INTO ${table} SELECT * FROM range(256)`)
      expect(await plan(0)).toEqual(whole)
      await db.run(`INSERT INTO ${table} VALUES (256)`)
      const partitioned = await plan(0)
      expect(partitioned.map((batch) => batch.done)).toEqual([16, 32])
      await db.run(`INSERT INTO ${table} SELECT * FROM range(8192)`)
      const large = await plan(0)
      expect(large).toHaveLength(BUILD_CHUNKS)
      const resumed = await plan(3)
      expect(resumed).toHaveLength(BUILD_CHUNKS - 3)
      expect(resumed[0]).toEqual({
        kind: 'partition',
        events: 'hash(session_id) % 32 = 3',
        stored: 'sid % 32 = 3',
        done: 4,
      })
      expect(large.slice(3)).toEqual(resumed)
      await db.run(`DELETE FROM ${table}`)
    }
  } finally {
    db.disconnectSync()
    instance.closeSync()
  }
})

it('publishes readiness and the final checkpoint together, including on retry', async () => {
  const instance = await DuckDBInstance.create(':memory:', { threads: '1', memory_limit: '256MB' })
  const db = await instance.connect()
  try {
    await db.run('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    const rows = async () => (await db.runAndReadAll('SELECT key, value FROM settings ORDER BY key')).getRows()
    await saveBuildProgress(db, 3, 'v1')
    const partial = [['stats_rollup_progress', '3']]
    expect(await rows()).toEqual(partial)
    await db.run('BEGIN')
    await saveBuildProgress(db, BUILD_CHUNKS, 'v1')
    await db.run('ROLLBACK')
    expect(await rows()).toEqual(partial)
    await db.run('BEGIN')
    await saveBuildProgress(db, BUILD_CHUNKS, 'v1')
    await db.run('COMMIT')
    expect(await rows()).toEqual([
      ['stats_rollup_built', 'v1'],
      ['stats_rollup_progress', String(BUILD_CHUNKS)],
    ])
  } finally {
    db.disconnectSync()
    instance.closeSync()
  }
})
