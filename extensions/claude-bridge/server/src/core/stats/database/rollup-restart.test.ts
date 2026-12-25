import 'reflect-metadata'
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { pendingRollup } from './rollup-window'
import { initSchema } from './schema'
import { startRollupBuild } from './rollup'
import { initRollupSchema } from './rollup-schema'
import { rollupReady } from './rollup-source'

let instance: DuckDBInstance
let db: DuckDBConnection

beforeEach(async () => {
  instance = await DuckDBInstance.create(':memory:')
  db = await instance.connect()
  await initSchema(db)
  await db.run(`INSERT INTO session_tokens (session_id, token_id, user_name, created_at)
    SELECT 's' || i, 'tok', 'alice', '2026-12-01T00:00:00Z' FROM range(64) t(i)`)
})

afterEach(() => {
  db.disconnectSync()
  instance.closeSync()
})

async function seed(count: number): Promise<void> {
  await db.run(`INSERT INTO jsonl_events (uuid, session_id, timestamp, type)
    SELECT 'u' || i, 's' || (i % 64), '2026-12-01T00:00:00Z', 'user' FROM range(${count}) t(i)`)
}

async function verifyTotals(expected: number): Promise<void> {
  for (const table of ['stats_rollup', 'stats_session_live', 'stats_user_model', 'stats_user_hour']) {
    const rows = (await db.runAndReadAll(`SELECT sum(user_msgs) FROM ${table}`)).getRows()
    expect(Number(rows[0]![0]), table).toBe(expected)
  }
  const sessions = (await db.runAndReadAll('SELECT sum(n) FROM stats_user_hour_sessions')).getRows()
  expect(Number(sessions[0]![0])).toBe(Math.min(expected, 64))
}

it('replaces previously built rows when a small history shrinks', async () => {
  await seed(120)
  await startRollupBuild(async () => db)
  await verifyTotals(120)
  await db.run("DELETE FROM jsonl_events WHERE uuid NOT IN ('u1', 'u2')")
  await db.run("DELETE FROM settings WHERE key IN ('stats_rollup_progress', 'stats_rollup_built')")
  await initRollupSchema(db)
  await startRollupBuild(async () => db)
  await verifyTotals(2)
})

it('resumes an uneven group of partitions from the last committed boundary', async () => {
  await seed(513)
  let commits = 0
  const interrupted = new Proxy(db, {
    get(target, key) {
      if (key === 'run') {
        return async (...args: Parameters<DuckDBConnection['run']>) => {
          if (args[0] === 'COMMIT' && ++commits === 2) throw new Error('interrupted')
          return target.run(...args)
        }
      }
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  await expect(startRollupBuild(async () => interrupted)).rejects.toThrow('interrupted')
  expect(rollupReady()).toBe(false)
  const saved = await db.runAndReadAll("SELECT value FROM settings WHERE key = 'stats_rollup_progress'")
  expect(saved.getRows()).toEqual([['11']])
  await initRollupSchema(db)
  await startRollupBuild(async () => db)
  expect(rollupReady()).toBe(true)
  await verifyTotals(513)
})

it('clears stale derived rows on an empty rebuild and restores a missing ready marker', async () => {
  await seed(2)
  await startRollupBuild(async () => db)
  await verifyTotals(2)
  await db.run('DELETE FROM jsonl_events; DELETE FROM stats_rollup')
  await db.run("DELETE FROM settings WHERE key IN ('stats_rollup_progress', 'stats_rollup_built')")
  await initRollupSchema(db)
  await startRollupBuild(async () => db)
  await verifyTotals(0)
  await db.run("DELETE FROM settings WHERE key = 'stats_rollup_built'")
  await initRollupSchema(db)
  expect(rollupReady()).toBe(false)
  await startRollupBuild(async () => db)
  await initRollupSchema(db)
  expect(rollupReady()).toBe(true)
  await verifyTotals(0)
})

it('prioritizes whole sessions without consuming unrelated windows across batch boundaries', async () => {
  await db.run("INSERT INTO stats_rollup_dirty VALUES ('s1'), ('s2')")
  await db.run("INSERT INTO stats_rollup_window VALUES ('s1', '2026-12-01 01:47:00'), ('s3', '2026-12-01 02:01:00')")
  const first = await pendingRollup(db, 1)
  expect(first).toEqual({ whole: [expect.objectContaining({ session_id: expect.stringMatching(/^s[12]$/) })] })
  await db.run('DELETE FROM stats_rollup_dirty')
  const second = await pendingRollup(db, 1)
  expect(second).toEqual({ windows: [expect.objectContaining({ cut: expect.any(String) })] })
  const both = await pendingRollup(db, 2)
  expect(both).toEqual({
    windows: expect.arrayContaining([
      expect.objectContaining({ sessionId: 's1', cut: '2026-12-01 01:45:00' }),
      expect.objectContaining({ sessionId: 's3', cut: '2026-12-01 02:00:00' }),
    ]),
  })
})

it('rolls back an empty build and sees events added before its retry', async () => {
  await db.run(
    "INSERT INTO stats_user_hour (u,hour,model,events,user_msgs,assistant_msgs,tk,ot) VALUES ('alice', '2026-12-01 01:00:00','m',3,3,0,0,0)",
  )
  await db.run('DROP TABLE stats_user_hour_sessions')
  await expect(startRollupBuild(async () => db)).rejects.toThrow(/stats_user_hour/)
  expect(rollupReady()).toBe(false)
  expect((await db.runAndReadAll('SELECT user_msgs FROM stats_user_hour')).getRows()).toEqual([[3n]])
  expect(
    (
      await db.runAndReadAll("SELECT key FROM settings WHERE key IN ('stats_rollup_progress','stats_rollup_built')")
    ).getRows(),
  ).toEqual([])
  await initRollupSchema(db)
  await seed(3)
  await startRollupBuild(async () => db)
  await verifyTotals(3)
})
