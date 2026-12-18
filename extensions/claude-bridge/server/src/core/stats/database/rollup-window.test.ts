import { testDirectorySync } from '../../../../test-support/test-directory.mts'
import 'reflect-metadata'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DuckDBConnection } from '@duckdb/node-api'

// A turn refreshes only its session's buckets from the changed rows on
// (rollup-window.ts). Every level must then equal a rebuild from nothing.

let dir: string
let lc: typeof import('./lifecycle')
let rollup: typeof import('./rollup')
let db: DuckDBConnection

const LEVELS = ['stats_rollup', 'stats_user_model', 'stats_user_hour', 'stats_user_hour_sessions', 'stats_session_live']
const rows = async (sql: string) => (await db.runAndReadAll(sql)).getRowObjects()
const drain = () => rollup.drainRollup(async () => db)

async function boot(): Promise<void> {
  vi.resetModules()
  lc = await import('./lifecycle')
  rollup = await import('./rollup')
  await lc.initStatsDb()
  db = await lc.getDb()
}

beforeEach(async () => {
  dir = testDirectorySync(join(tmpdir(), 'bridge-rollup-window-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  await boot()
  await rollup.startRollupBuild(async () => db)
  for (const [sid, user] of [
    ['s1', 'ann'],
    ['s2', 'bob'],
  ] as const)
    await db.run(
      `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted) VALUES (?, ?, ?, '2026-12-01T00:00:00Z', 0)`,
      [sid, `tok-${user}`, user],
    )
}, 60_000)

afterEach(async () => {
  await drain()
  await lc.closeDb()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

async function transcript(
  sid: string,
  uuid: string,
  ts: string,
  type: string,
  mid: string | null,
  out = 0,
): Promise<void> {
  await db.run(
    `INSERT INTO jsonl_events (uuid, session_id, timestamp, type, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, message_id, token_id)
     VALUES (?, ?, ?, ?, ?, 3, ?, 100, 10, ?, ?)`,
    [uuid, sid, ts, type, type === 'assistant' ? 'claude-haiku-5-5' : null, out, mid, mid ? 'tok' : null] as never[],
  )
  const m = rollup.markRowsDirtySql([uuid])
  await db.run(m.sql, m.params)
}

async function proxy(sid: string, mid: string, ts: string, out: number): Promise<void> {
  await db.run(
    `INSERT INTO proxy_usage (message_id, session_id, timestamp, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cache_write_1h_tokens, token_id, user_name, is_subagent)
     VALUES (?, ?, ?, 'claude-haiku-5-5', 3, ?, 100, 10, 0, 'tok', 'ann', 0)`,
    [mid, sid, ts, out] as never[],
  )
  const m = rollup.markProxyDirtySql(mid)
  await db.run(m.sql, m.params)
}

/** Every level now, against the same levels rebuilt from empty tables. */
async function expectEqualToRebuild(): Promise<void> {
  // One native submission snapshots all levels before the rebuild. Avoid ten
  // event-loop/native-worker handoffs for this single fixture operation.
  await db.run(
    LEVELS.map((t) => `CREATE OR REPLACE TEMP TABLE was_${t} AS SELECT * FROM ${t}; DELETE FROM ${t}`).join('; '),
  )
  await db.run(
    `INSERT INTO stats_rollup_dirty SELECT DISTINCT session_id FROM jsonl_events UNION SELECT session_id FROM proxy_usage ON CONFLICT DO NOTHING`,
  )
  await drain()
  const diff = await rows(
    LEVELS.map(
      (t) =>
        `SELECT '${t}' AS name, COUNT(*) AS n FROM ((SELECT * FROM was_${t} EXCEPT ALL SELECT * FROM ${t}) UNION ALL (SELECT * FROM ${t} EXCEPT ALL SELECT * FROM was_${t}))`,
    ).join(' UNION ALL '),
  )
  expect(diff.map((row) => ({ table: row.name, differing: Number(row.n) }))).toEqual(
    LEVELS.map((table) => ({ table, differing: 0 })),
  )
}

const sessionTotals = async (sid: string) =>
  (
    await rows(
      `SELECT CAST(SUM(assistant_msgs) AS INTEGER) AS a, CAST(SUM(output_tokens) AS INTEGER) AS o FROM stats_rollup WHERE session_id = '${sid}'`,
    )
  )[0]

it('refreshes a turn by window: only the session window is queued and drained', async () => {
  await transcript('s1', 'u1', '2026-12-10T09:00:00.000Z', 'user', null)
  await transcript('s1', 'a1', '2026-12-10T09:00:02.000Z', 'assistant', 'm1', 40)
  await transcript('s2', 'b1', '2026-12-10T09:01:00Z', 'user', null)
  expect(await rows(`SELECT COUNT(*) AS n FROM stats_rollup_dirty`)).toEqual([{ n: 0n }])
  expect((await rows(`SELECT session_id FROM stats_rollup_window ORDER BY 1`)).map((r) => r.session_id)).toEqual([
    's1',
    's2',
  ])
  await drain()
  expect(await rows(`SELECT COUNT(*) AS n FROM stats_rollup_window`)).toEqual([{ n: 0n }])
  expect(await sessionTotals('s1')).toEqual({ a: 1, o: 40 })
  await expectEqualToRebuild()
})

it('counts a reply whose records straddle a bucket boundary once, with its final counters', async () => {
  await transcript('s1', 'a1', '2026-12-10T09:00:02.000Z', 'assistant', 'm1', 40)
  // The stream's first record and the proxy row land before 10:15, the final record after it.
  await proxy('s1', 'm2', '2026-12-10T10:14:58.000Z', 70)
  await transcript('s1', 'a2a', '2026-12-10T10:14:59.500Z', 'assistant', 'm2', 12)
  await drain()
  expect(await sessionTotals('s1')).toEqual({ a: 2, o: 110 })
  await transcript('s1', 'a2b', '2026-12-10T10:15:01Z', 'assistant', 'm2', 65)
  await drain()
  // One canonical row (the latest), MAX over its records and the proxy: 40 + 70.
  expect(await sessionTotals('s1')).toEqual({ a: 2, o: 110 })
  expect(
    await rows(
      `SELECT strftime(bucket, '%H:%M') AS b, CAST(assistant_msgs AS INTEGER) AS a FROM stats_rollup WHERE session_id = 's1' AND assistant_msgs > 0 ORDER BY 1`,
    ),
  ).toEqual([
    { b: '09:00', a: 1 },
    { b: '10:15', a: 1 },
  ])
  await expectEqualToRebuild()
})

it('drops a proxy row from its older bucket once the transcript twin arrives later', async () => {
  await proxy('s2', 'm3', '2026-12-10T11:44:00Z', 9)
  await drain()
  expect(await sessionTotals('s2')).toEqual({ a: 1, o: 9 })
  await transcript('s2', 'b3', '2026-12-10T12:02:00Z', 'assistant', 'm3', 5)
  await drain()
  expect(await sessionTotals('s2')).toEqual({ a: 1, o: 9 })
  await expectEqualToRebuild()
})

it('keeps a window across a failed drain and a restart, then applies it', async () => {
  await transcript('s1', 'a4', '2026-12-10T13:00:00Z', 'assistant', 'm4', 7)
  const failing = Object.create(db) as DuckDBConnection
  failing.run = (async (sql: string, ...args: never[]) => {
    if (/^\s*INSERT INTO stats_rollup \(/.test(sql)) throw new Error('disk full')
    return db.run(sql, ...args)
  }) as DuckDBConnection['run']
  await expect(rollup.drainRollup(async () => failing)).rejects.toThrow('disk full')
  expect(await rows(`SELECT session_id FROM stats_rollup_window`)).toEqual([{ session_id: 's1' }])
  await lc.closeDb()
  await boot()
  expect(await rows(`SELECT session_id FROM stats_rollup_window`)).toEqual([{ session_id: 's1' }])
  await drain()
  expect(await sessionTotals('s1')).toEqual({ a: 1, o: 7 })
  await expectEqualToRebuild()
}, 60_000)

it('lets a whole-session mark override a pending window', async () => {
  await transcript('s2', 'b5', '2026-12-10T14:00:00Z', 'user', null)
  await db.run(`UPDATE session_tokens SET user_name = 'carol' WHERE session_id = 's2'`)
  await rollup.markRollupSessionsDirty(db, ['s2'])
  await drain()
  expect(await rows(`SELECT DISTINCT u FROM stats_rollup WHERE session_id = 's2'`)).toEqual([{ u: 'carol' }])
  expect(await rows(`SELECT COUNT(*) AS n FROM stats_rollup_window`)).toEqual([{ n: 0n }])
  await expectEqualToRebuild()
})
