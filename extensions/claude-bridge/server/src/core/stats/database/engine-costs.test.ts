import 'reflect-metadata'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { DuckDBConnection } from '@duckdb/node-api'
import { geminiCost } from '../../../shared/gemini-pricing'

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
  dir = mkdtempSync(join(tmpdir(), 'bridge-engine-costs-'))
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
  const hour = timestamp.slice(0, 13)
  expect(series.hours).toEqual([{ hour, engine: 'antigravity', usd: expect.closeTo(0.75 + tableUsd, 9) }])
  const claudeOnly = await json('/api/dashboard/costs?days=7&engine=claude')
  expect(claudeOnly.engines).toEqual({})
})
