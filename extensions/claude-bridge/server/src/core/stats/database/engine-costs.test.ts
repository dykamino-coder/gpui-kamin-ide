import { testDirectorySync } from '../../../../test-support/test-directory.mts'
import 'reflect-metadata'
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { DuckDBConnection } from '@duckdb/node-api'
import { geminiCost } from '@kamin/bridge-contracts/gemini-pricing'

// An engine that reports its own cost (agy's `system/engine_cost` lines) is
// shown at that figure on the dashboard, for the sessions it reported; its
// other sessions keep the registry's price table. Same shape for every engine.

let dir: string
let db: DuckDBConnection
let lc: typeof import('./lifecycle')
let rollup: typeof import('./rollup')
let app: Hono
const timestamp = new Date(Date.now() - 3_600_000).toISOString()
const MODEL = 'gemini-4-hydrogen-low'
const usage = { input_tokens: 20_000, output_tokens: 1_000, cache_read_input_tokens: 0 }
const tableUsd = geminiCost(MODEL, { input: 20_000, output: 1_000, cacheRead: 0, cacheWrite: 0 })!

function transcript(session: string, lines: object[]): string {
  const folder = join(dir, 'transcripts')
  mkdirSync(folder, { recursive: true })
  const path = join(folder, `${session}.jsonl`)
  writeFileSync(path, lines.map((l) => JSON.stringify({ sessionId: session, timestamp, ...l })).join('\n') + '\n')
  return path
}

const agyTurn = (session: string) => [
  { uuid: `${session}-u`, type: 'user', engine: 'antigravity', message: { role: 'user', content: 'hi' } },
  { uuid: `${session}-usage`, type: 'system', subtype: 'api_usage', engine: 'antigravity', model: MODEL, usage },
]

beforeAll(async () => {
  dir = testDirectorySync(join(tmpdir(), 'bridge-engine-costs-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.resetModules()
  lc = await import('./lifecycle')
  rollup = await import('./rollup')
  await lc.initStatsDb()
  db = await lc.getDb()
  for (const id of ['agy-own', 'agy-table', 'agy-deleted'])
    await db.run(
      `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted) VALUES (?, 'token', 'alice', ?, ?)`,
      [id, timestamp, id === 'agy-deleted' ? 1 : 0],
    )
  const sweeper = await import('../jsonl-sweeper')
  const own = [
    ...agyTurn('agy-own'),
    { uuid: 'c1', type: 'system', subtype: 'engine_cost', engine: 'antigravity', costUsd: 0.25, estimated: true },
    { uuid: 'c2', type: 'system', subtype: 'engine_cost', engine: 'antigravity', costUsd: 0.5 },
    // Claude lines never carry an engine cost (engine-accounting.ts).
    { uuid: 'c-claude', type: 'system', subtype: 'engine_cost', costUsd: 9 },
  ]
  for (const [session, lines] of [
    ['agy-own', own],
    ['agy-table', agyTurn('agy-table')],
    [
      'agy-deleted',
      [
        ...agyTurn('agy-deleted'),
        { uuid: 'c3', type: 'system', subtype: 'engine_cost', engine: 'antigravity', costUsd: 7 },
      ],
    ],
  ] as const) {
    const path = transcript(session, [...lines])
    await sweeper.sweepOneByPath(path)
    // A full rescan of the same lines never counts a cost twice.
    writeFileSync(
      path,
      [...lines].map((l) => JSON.stringify({ sessionId: session, timestamp, ...l })).join('\n') + '\n\n',
    )
    await db.run(`DELETE FROM jsonl_offsets WHERE file_path = ?`, [path])
    await sweeper.sweepOneByPath(path)
  }
  await rollup.startRollupBuild(async () => db)
  app = new Hono()
  ;(await import('../../dashboard/controllers/users')).registerUserRoutes(app)
  ;(await import('../../dashboard/controllers/costs')).registerCostRoutes(app)
}, 120_000)

afterAll(async () => {
  await lc.closeDb()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

async function json(url: string) {
  const response = await app.request(url)
  expect(response.status).toBe(200)
  return response.json() as Promise<any>
}

it('stores each engine cost line once, never a Claude line', async () => {
  const rows = (await db.runAndReadAll(`SELECT uuid, engine, cost_usd FROM engine_costs ORDER BY uuid`)).getRowObjects()
  expect(rows.map((r) => [r.uuid, r.engine, r.cost_usd])).toEqual([
    ['c1', 'antigravity', 0.25],
    ['c2', 'antigravity', 0.5],
    ['c3', 'antigravity', 7],
  ])
})

it('shows the reported figure in place of the table for that session, the table for the others', async () => {
  const users = await json('/api/dashboard/users?engine=antigravity')
  const agy = users.find((u: any) => u.userName === 'alice').costs.antigravity
  expect(agy.reportedUsd).toBeCloseTo(0.75, 9)
  expect(agy.usd).toBeCloseTo(0.75 + tableUsd, 9)
  expect(agy.estimated).toBe(true)
  expect(agy.unpricedTokens).toBe(0)
  // Older dashboards read the same amount where they always did.
  expect(users[0].apiEquivalent.antigravity.apiEquivalentUsd).toBeCloseTo(0.75 + tableUsd, 9)
})

it('spreads the same spend over hours, with the period total per engine', async () => {
  const series = await json('/api/dashboard/costs?days=7')
  expect(series.ready).toBe(true)
  expect(series.engines.antigravity.usd).toBeCloseTo(0.75 + tableUsd, 9)
  const hour = `${timestamp.slice(0, 14)}${String(Math.floor(new Date(timestamp).getUTCMinutes() / 15) * 15).padStart(2, '0')}`
  expect(series.hours).toEqual([{ hour, engine: 'antigravity', usd: expect.closeTo(0.75 + tableUsd, 9) }])
  const claudeOnly = await json('/api/dashboard/costs?days=7&engine=claude')
  expect(claudeOnly.engines).toEqual({})
})

it('rev59-6 rebuilds a legacy EOF projection in resumable batches without changing the journal', async () => {
  const sweeper = await import('../jsonl-sweeper')
  const path = transcript('upgrade', [
    ...agyTurn('upgrade'),
    { uuid: 'upgrade-c1', type: 'system', subtype: 'engine_cost', engine: 'antigravity', costUsd: 0.12 },
    { uuid: 'upgrade-c2', type: 'system', subtype: 'engine_cost', engine: 'antigravity', costUsd: 0.03 },
  ])
  const bytes = readFileSync(path)
  const stat = statSync(path)
  await db.run(
    `INSERT INTO jsonl_offsets (file_path, last_offset, last_size, last_mtime)
    VALUES (?, ?, ?, ?)`,
    [path, bytes.length, bytes.length, stat.mtimeMs],
  )
  const first = await sweeper.sweepOneByPath(path, undefined, undefined, 200)
  expect(first.pending).toBe(true)
  const checkpoint = (
    await db.runAndReadAll(`SELECT last_offset, projection_state FROM jsonl_offsets WHERE file_path = ?`, [path])
  ).getRowObjects()[0]!
  expect(Number(checkpoint.last_offset)).toBeGreaterThan(0)
  expect(Number(checkpoint.last_offset)).toBeLessThan(bytes.length)
  expect(checkpoint.projection_state).toBeTruthy()
  // Interrupt between slices and reopen the database. Neither a reader nor an
  // in-memory cursor survives; the committed projection must be sufficient.
  await lc.closeDb()
  await lc.initStatsDb()
  db = await lc.getDb()
  // Also fail the next checkpoint before COMMIT: its rows and cursor must roll
  // back together, so retrying cannot lose or double-count a cost.
  const interrupted = new Proxy(db, {
    get(target, key) {
      if (key === 'run')
        return (sql: string, ...args: any[]) => {
          if (sql.includes('INSERT INTO jsonl_offsets')) throw new Error('interrupted checkpoint')
          return target.run(sql, ...args)
        }
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const getDb = vi.spyOn(lc, 'getDb').mockResolvedValue(interrupted)
  try {
    await sweeper.sweepOneByPath(path, undefined, undefined, 200)
  } finally {
    getDb.mockRestore()
  }
  const failed = (
    await db.runAndReadAll(`SELECT last_offset FROM jsonl_offsets WHERE file_path = ?`, [path])
  ).getRowObjects()[0]!
  expect(Number(failed.last_offset)).toBe(Number(checkpoint.last_offset))
  for (let n = 0; n < 20; n++) {
    const result = await sweeper.sweepOneByPath(path, undefined, undefined, 200)
    if (!result.pending) break
  }
  expect(readFileSync(path)).toEqual(bytes)
  appendFileSync(
    path,
    JSON.stringify({
      sessionId: 'upgrade',
      timestamp,
      uuid: 'upgrade-c3',
      type: 'system',
      subtype: 'engine_cost',
      engine: 'antigravity',
      costUsd: 0.02,
    }) + '\n',
  )
  await sweeper.sweepOneByPath(path)
  await sweeper.sweepOneByPath(path)
  const rows = (
    await db.runAndReadAll(`SELECT SUM(cost_usd) AS usd, COUNT(*) AS n FROM engine_costs WHERE session_id = 'upgrade'`)
  ).getRowObjects()[0]!
  expect(Number(rows.n)).toBe(3)
  expect(Number(rows.usd)).toBeCloseTo(0.17, 9)
})

it('rev59-7 covers usage events rather than hiding later days of the session', async () => {
  const sweeper = await import('../jsonl-sweeper')
  await db.run(
    `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted)
    VALUES ('coverage', 'token', 'coverage-owner', ?, 0)`,
    [timestamp],
  )
  const path = transcript('coverage', [
    { ...agyTurn('coverage')[1], timestamp: '2026-12-01T12:00:00Z' },
    {
      uuid: 'coverage-cost',
      type: 'system',
      subtype: 'engine_cost',
      engine: 'antigravity',
      costUsd: 1,
      timestamp: '2026-12-02T01:00:00Z',
    },
    { ...agyTurn('coverage')[1], uuid: 'coverage-later', timestamp: '2026-12-02T12:00:00Z' },
  ])
  await sweeper.sweepOneByPath(path)
  await rollup.drainRollup(async () => db)
  const { costSeries } = await import('../../dashboard/controllers/costs')
  const first = await costSeries(1, 'antigravity', Date.parse('2026-12-01T18:00:00Z'))
  const second = await costSeries(1, 'antigravity', Date.parse('2026-12-02T18:00:00Z'))
  expect(first.hours.find((h) => h.hour === '2026-12-01T12:00')?.usd).toBeCloseTo(1, 9)
  expect(second.hours.find((h) => h.hour === '2026-12-02T12:00')?.usd).toBeCloseTo(tableUsd, 9)
})

it('rev59-9 uses the viewer calendar for both the period and its buckets', async () => {
  const { costSeries } = await import('../../dashboard/controllers/costs')
  const series = await costSeries(7, null, Date.parse('2026-12-02T07:00:00Z'), 'Asia/Tashkent')
  expect(series.since).toBe('2026-11-25T19:00:00.000Z')
  expect(series.until).toBe('2026-12-02T19:00:00.000Z')
  const dst = await costSeries(2, null, Date.parse('2026-11-01T18:00:00Z'), 'America/New_York')
  expect(dst.since).toBe('2026-10-31T04:00:00.000Z')
  expect(dst.until).toBe('2026-11-02T05:00:00.000Z')
})

it('rev59-12 keeps model-less service tokens in the user cost projection', async () => {
  const sweeper = await import('../jsonl-sweeper')
  await db.run(
    `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted)
    VALUES ('unknown-model', 'token', 'unknown-owner', ?, 0)`,
    [timestamp],
  )
  await sweeper.sweepOneByPath(
    transcript('unknown-model', [
      {
        uuid: 'unknown-usage',
        type: 'system',
        subtype: 'api_usage',
        engine: 'antigravity',
        usageKind: 'service',
        usage,
      },
    ]),
  )
  await rollup.drainRollup(async () => db)
  const users = await json('/api/dashboard/users?engine=antigravity')
  expect(users.find((u: any) => u.userName === 'unknown-owner').costs.antigravity.unpricedTokens).toBe(21_000)
})

it.each([4, 3, 2, 1, 0])(
  'rev59-6 replay equals a fresh projection at journal length %i',
  async (length) => {
    const { sweepOneByPath } = await import('../jsonl-sweeper')
    const native = (uuid: string, costUsd: number) => ({
      uuid,
      type: 'system',
      subtype: 'engine_cost',
      engine: 'antigravity',
      costUsd,
      costMode: 'cumulative',
    })
    const id = `replay-${length}`
    const lines = [
      agyTurn(id)[1]!,
      { ...agyTurn(id)[1], uuid: `${id}-usage-two` },
      native(`${id}-maximum`, 1),
      native(`${id}-zero`, 0),
      native(`${id}-higher`, 1.2),
    ]
    const path = transcript(id, lines)
    const snapshot = async (id: string) => ({
      costs: (
        await db.runAndReadAll('SELECT uuid, cost_usd FROM engine_costs WHERE session_id = ? ORDER BY uuid', [id])
      ).getRowObjects(),
      allocations: (
        await db.runAndReadAll(
          'SELECT usage_uuid, cost_usd FROM engine_allocations WHERE session_id = ? ORDER BY usage_uuid',
          [id],
        )
      ).getRowObjects(),
      events: (
        await db.runAndReadAll(
          'SELECT uuid, type, input_tokens, output_tokens FROM jsonl_events WHERE session_id = ? ORDER BY uuid',
          [id],
        )
      ).getRowObjects(),
    })
    await sweepOneByPath(path)
    {
      transcript(id, lines.slice(0, length))
      const fresh = transcript(
        `fresh-${length}`,
        lines.slice(0, length).map((line) => ({ ...line, uuid: `fresh-${length}:${line.uuid}` })),
      )
      await sweepOneByPath(path)
      await sweepOneByPath(path)
      await sweepOneByPath(fresh)
      expect(await snapshot(id)).toEqual(
        JSON.parse(JSON.stringify(await snapshot(`fresh-${length}`)).replace(/fresh-\d+:/g, '')),
      )
    }
  },
  30_000,
)

it('rev59-B5 rescans a journal rewritten in place and grown between scans', async () => {
  const { sweepOneByPath } = await import('../jsonl-sweeper')
  const cost = (uuid: string, costUsd: number) => ({
    uuid,
    type: 'system',
    subtype: 'engine_cost',
    engine: 'antigravity',
    costUsd,
  })
  const path = transcript('rewritten', [...agyTurn('rewritten'), cost('cost-old', 0.25)])
  await sweepOneByPath(path)
  // Same file, same length up to the old end, different content; then it grows.
  const replaced = [...agyTurn('rewritten'), cost('cost-new', 0.75)]
  const before = statSync(path)
  writeFileSync(
    path,
    replaced.map((l) => JSON.stringify({ sessionId: 'rewritten', timestamp, ...l })).join('\n') + '\n',
  )
  expect(statSync(path).size).toBe(before.size)
  expect(statSync(path).ino).toBe(before.ino)
  appendFileSync(path, JSON.stringify({ sessionId: 'rewritten', timestamp, ...cost('cost-more', 0.5) }) + '\n')
  await sweepOneByPath(path)
  const rows = (
    await db.runAndReadAll('SELECT uuid FROM engine_costs WHERE session_id = ? ORDER BY uuid', ['rewritten'])
  ).getRowObjects()
  expect(rows.map((r) => r.uuid)).toEqual(['cost-more', 'cost-new'])
})

it('rev59-7 allocates a native increase across a temporary zero on the usage day', async () => {
  const { sweepOneByPath } = await import('../jsonl-sweeper')
  const own = (uuid: string, costUsd: number, timestamp: string) => ({
    uuid,
    type: 'system',
    subtype: 'engine_cost',
    engine: 'antigravity',
    costUsd,
    costMode: 'cumulative',
    timestamp,
  })
  await sweepOneByPath(
    transcript('zero-pending', [
      { ...agyTurn('zero-pending')[1], uuid: 'pending-one', timestamp: '2026-12-01T12:00:00Z' },
      own('pending-c1', 0.1, '2026-12-01T13:00:00Z'),
      { ...agyTurn('zero-pending')[1], uuid: 'pending-two', timestamp: '2026-12-02T12:00:00Z' },
      own('pending-zero', 0, '2026-12-02T13:00:00Z'),
      own('pending-c2', 0.14, '2026-12-03T13:00:00Z'),
    ]),
  )
  const rows = (
    await db.runAndReadAll(
      "SELECT usage_uuid, timestamp, cost_usd FROM engine_allocations WHERE session_id = 'zero-pending' ORDER BY usage_uuid",
    )
  ).getRowObjects()
  expect(rows).toEqual([
    { usage_uuid: 'pending-one', timestamp: '2026-12-01T12:00:00Z', cost_usd: expect.closeTo(0.1, 9) },
    { usage_uuid: 'pending-two', timestamp: '2026-12-02T12:00:00Z', cost_usd: expect.closeTo(0.04, 9) },
  ])
})

it('rev59-10 recognizes legacy CHECKPOINT usage across reader checkpoints', async () => {
  const { sweepOneByPath } = await import('../jsonl-sweeper')
  const identity = { parentUuid: 'old-parent', timestamp: '2026-12-01T12:00:00Z' }
  const path = transcript('legacy-checkpoint', [
    agyTurn('legacy-checkpoint')[1]!,
    {
      ...agyTurn('legacy-checkpoint')[1],
      uuid: 'old-checkpoint',
      usage: { input_tokens: 90_000, output_tokens: 100 },
      ...identity,
    },
    { uuid: 'old-boundary', type: 'system', subtype: 'compact_boundary', engine: 'antigravity', ...identity },
  ])
  for (let n = 0; n < 10; n++) if (!(await sweepOneByPath(path, undefined, undefined, 1)).pending) break
  const rows = (
    await db.runAndReadAll(
      "SELECT uuid, type, input_tokens FROM jsonl_events WHERE session_id = 'legacy-checkpoint' ORDER BY uuid",
    )
  ).getRowObjects()
  expect(rows.find((r) => r.uuid === 'old-checkpoint')).toMatchObject({ type: 'service', input_tokens: 90_000 })
  expect(rows.filter((r) => r.type === 'assistant')).toHaveLength(1)
})

it('prices long service usage with the same tariff flags in every cost projection', async () => {
  const { sweepOneByPath } = await import('../jsonl-sweeper')
  const id = 'long-service'
  await db.run(
    `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted) VALUES (?, 'token', ?, ?, 0)`,
    [id, id, timestamp],
  )
  await sweepOneByPath(
    transcript(id, [{ ...agyTurn(id)[1], usageKind: 'service', usage: { input_tokens: 300_000, output_tokens: 100 } }]),
  )
  await rollup.drainRollup(async () => db)
  const { userCostRows } = await import('./stats-queries')
  const { hourlySpendRows } = await import('./engine-costs')
  expect((await userCostRows(db)).find((r) => r.user_name === id)).toMatchObject({
    long_prompt: true,
    long_context: true,
    input_tokens: 300_000,
  })
  expect(
    (await hourlySpendRows(db, new Date(Date.parse(timestamp) - 3_600_000).toISOString(), 'antigravity')).some(
      (r) => r.input_tokens >= 300_000 && r.long_prompt && r.long_context,
    ),
  ).toBe(true)
})

it.each([
  [
    'Asia/Kolkata',
    '2026-12-01T18:29:00Z',
    '2026-12-01T18:30:00Z',
    '2026-12-02T06:00:00Z',
    '2026-12-01T18:30:00.000Z',
    '2026-12-02T18:30:00.000Z',
  ],
  [
    'America/New_York',
    '2026-03-08T04:59:00Z',
    '2026-03-08T05:00:00Z',
    '2026-03-08T18:00:00Z',
    '2026-03-08T05:00:00.000Z',
    '2026-03-09T04:00:00.000Z',
  ],
  [
    'America/New_York',
    '2026-11-01T03:59:00Z',
    '2026-11-01T04:00:00Z',
    '2026-11-01T18:00:00Z',
    '2026-11-01T04:00:00.000Z',
    '2026-11-02T05:00:00.000Z',
  ],
])('rev59-9 cards equal bars across local midnight in %s (%s)', async (tz, before, after, now, since, until) => {
  const { costSeries } = await import('../../dashboard/controllers/costs')
  const baseline = await costSeries(1, 'antigravity', Date.parse(now), tz)
  const id = `calendar-${after}`.replace(/:/g, '-')
  await db.run(
    `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted) VALUES (?, 'token', ?, ?, 0)`,
    [id, id, before],
  )
  const { sweepOneByPath } = await import('../jsonl-sweeper')
  await sweepOneByPath(
    transcript(
      id,
      [before, after].map((timestamp, i) => ({
        uuid: `${id}-${i}`,
        type: 'system',
        subtype: 'engine_cost',
        engine: 'antigravity',
        costUsd: i ? 0.3 : 0.2,
        timestamp,
      })),
    ),
  )
  await rollup.drainRollup(async () => db)
  const series = await costSeries(1, 'antigravity', Date.parse(now), tz)
  expect(series.since).toBe(since)
  expect(series.until).toBe(until)
  expect(series.engines.antigravity!.usd).toBeCloseTo(
    series.hours.reduce((sum, h) => sum + h.usd, 0),
    9,
  )
  expect(series.engines.antigravity!.usd - (baseline.engines.antigravity?.usd ?? 0)).toBeCloseTo(0.3, 9)
  expect(
    series.hours.reduce((sum, h) => sum + h.usd, 0) - baseline.hours.reduce((sum, h) => sum + h.usd, 0),
  ).toBeCloseTo(0.3, 9)
  expect(series.hours.some((h) => h.hour.startsWith(before.slice(0, 16)))).toBe(false)
  expect(series.hours.some((h) => h.hour === after.slice(0, 16) && h.usd >= 0.3)).toBe(true)
})
