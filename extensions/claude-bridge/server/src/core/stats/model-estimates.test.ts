import 'reflect-metadata'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { CostSeries, EngineSpend } from '@kamin/bridge-contracts/engine-spend'
import type { DuckDBConnection } from '@duckdb/node-api'
import { anthropicCost, anthropicRate } from '@kamin/bridge-contracts/anthropic-pricing'

let dir: string
let db: DuckDBConnection
let app: Hono
let lc: typeof import('./database/lifecycle')
let rollup: typeof import('./database/rollup')
let sweeper: typeof import('./jsonl-sweeper')
const at = (minute: number) => `2026-12-01T12:${String(minute).padStart(2, '0')}:00.000Z`
const usage = { input_tokens: 1000, output_tokens: 100 }
const response = (uuid: string, minute: number, model?: string, engine = 'codex') => ({
  uuid,
  type: 'system',
  subtype: 'api_usage',
  engine,
  timestamp: at(minute),
  usage,
  ...(model ? { model } : {}),
})
const service = (uuid: string, minute: number) => ({ ...response(uuid, minute), usageKind: 'service' })

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bridge-models-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.resetModules()
  lc = await import('./database/lifecycle')
  rollup = await import('./database/rollup')
  sweeper = await import('./jsonl-sweeper')
  await lc.initStatsDb()
  db = await lc.getDb()
  await rollup.startRollupBuild(async () => db)
  app = new Hono()
  ;(await import('../dashboard/controllers/users')).registerUserRoutes(app)
  ;(await import('../dashboard/controllers/costs')).registerCostRoutes(app)
  ;(await import('../dashboard/controllers/stats')).registerStatsRoutes(app)
}, 60_000)

afterAll(async () => {
  await rollup.drainRollup(async () => db)
  await lc.closeDb()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

async function sweep(session: string, lines: object[], parent: string | null = null): Promise<string> {
  if (!parent)
    await db.run(
      `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted) VALUES (?, 'token', ?, ?, 0)
       ON CONFLICT DO NOTHING`,
      [session, session, at(0)],
    )
  const folder = parent ? join(dir, 'transcripts', parent, 'subagents') : join(dir, 'transcripts')
  mkdirSync(folder, { recursive: true })
  const file = join(folder, `${session}.jsonl`)
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
  await sweeper.sweepOneByPath(file, !!parent, parent)
  await rollup.drainRollup(async () => db)
  return file
}
const models = async (session: string) =>
  (
    await db.runAndReadAll(
      `SELECT uuid, model, COALESCE(model_estimated, FALSE) AS estimated FROM jsonl_events WHERE session_id = ? ORDER BY uuid`,
      [session],
    )
  )
    .getRowObjects()
    .map((r) => [r.uuid, r.model, r.estimated])
const get = async <T>(url: string) => (await (await app.request(url)).json()) as T
const spendOf = async (user: string, engine: string) =>
  (await get<Array<{ userName: string; costs: Record<string, EngineSpend> }>>('/api/dashboard/users')).find(
    (u) => u.userName === user,
  )!.costs[engine]!

it('gives a compaction the model of the answer before it, else of the one after it', async () => {
  await sweep('compacted', [
    service('a0', 0),
    response('a1', 1, 'gpt-6-sol'),
    response('a2', 2, 'gpt-6-luna'),
    service('a3', 3),
    response('a4', 4, 'gpt-6-sol'),
  ])
  expect(await models('compacted')).toEqual([
    ['a0', 'gpt-6-sol', true],
    ['a1', 'gpt-6-sol', false],
    ['a2', 'gpt-6-luna', false],
    ['a3', 'gpt-6-luna', true],
    ['a4', 'gpt-6-sol', false],
  ])
  const spend = await spendOf('compacted', 'codex')
  expect(spend.unpricedTokens).toBe(0)
  expect(spend.estimatedModelTokens).toBe(2200)
})

it('keeps the model an engine named, and never crosses engines', async () => {
  await sweep('mixed', [
    response('b1', 1, 'gemini-4-hydrogen-low', 'antigravity'),
    service('b2', 2),
    { ...service('b3', 3), engine: 'antigravity', model: 'gemini-4-hydrogen' },
  ])
  expect(await models('mixed')).toEqual([
    ['b1', 'gemini-4-hydrogen-low', false],
    ['b2', null, false],
    ['b3', 'gemini-4-hydrogen', false],
  ])
  expect((await spendOf('mixed', 'codex')).unpricedTokens).toBe(1100)
})

it('prices a Claude line without a model as its neighbour', async () => {
  const line = (uuid: string, minute: number, model?: string) => ({
    uuid,
    type: 'assistant',
    timestamp: at(minute),
    message: { id: uuid, content: [], usage, ...(model ? { model } : {}) },
  })
  await sweep('claude-line', [line('c1', 1, 'claude-haiku-5-5'), line('c2', 2)])
  expect(await models('claude-line')).toEqual([
    ['c1', 'claude-haiku-5-5', false],
    ['c2', 'claude-haiku-5-5', true],
  ])
  const one = anthropicCost(anthropicRate('claude-haiku-5-5'), {
    input: 1000,
    output: 100,
    cacheRead: 0,
    cacheWrite: 0,
  })
  const spend = await spendOf('claude-line', 'claude')
  expect(spend.usd).toBeCloseTo(2 * one, 12)
  expect(spend.estimatedModelTokens).toBe(1100)
})

it('gives a subagent without any model its parent’s', async () => {
  await sweep('parent', [response('d1', 1, 'gpt-6-sol'), response('d2', 5, 'gpt-6-luna')])
  await sweep('agent-one', [response('e1', 3), response('e2', 6)], 'parent')
  expect(await models('agent-one')).toEqual([
    ['e1', 'gpt-6-sol', true],
    ['e2', 'gpt-6-luna', true],
  ])
})

it('prices the rows stored before estimates existed, once', async () => {
  const { fillPastModelsOnce } = await import('./model-estimates')
  await sweep('past', [response('f1', 1, 'gpt-6-sol'), service('f2', 2)])
  await sweep('agent-past', [response('g1', 3)], 'past')
  await db.run(`UPDATE jsonl_events SET model = NULL, model_estimated = NULL WHERE uuid IN ('f2', 'g1')`)
  await rollup.markRollupSessionsDirty(db, ['past', 'agent-past'])
  await rollup.drainRollup(async () => db)
  // The chat's own row and its subagent's.
  expect((await spendOf('past', 'codex')).unpricedTokens).toBe(2200)

  await db.run(`DELETE FROM settings WHERE key = 'model_estimates_v1_filled'`)
  expect(await fillPastModelsOnce(db)).toBeGreaterThanOrEqual(2)
  await rollup.drainRollup(async () => db)
  expect(await models('past')).toEqual([
    ['f1', 'gpt-6-sol', false],
    ['f2', 'gpt-6-sol', true],
  ])
  expect(await models('agent-past')).toEqual([['g1', 'gpt-6-sol', true]])
  expect(await spendOf('past', 'codex')).toMatchObject({ unpricedTokens: 0, estimatedModelTokens: 2200 })
  expect(await fillPastModelsOnce(db)).toBe(0)
})

it.each([
  ['the list', ''],
  ['the list and the disk', '?rmFile=1'],
])('deleting a chat from %s leaves what it cost', async (_name, query) => {
  const id = `removed${query ? '-file' : ''}`
  await sweep(id, [response(`${id}-1`, 1, 'gpt-6-sol'), service(`${id}-2`, 2)])
  const costs = () => get<CostSeries>('/api/dashboard/costs?days=400')
  const before = { user: await spendOf(id, 'codex'), total: (await costs()).engines.codex }
  expect(before.user.usd).toBeGreaterThan(0)

  const removed = await app.request(`/api/dashboard/sessions/${id}${query}`, { method: 'DELETE' })
  expect(await removed.json()).toMatchObject({ softDeleted: true })
  expect({ user: await spendOf(id, 'codex'), total: (await costs()).engines.codex }).toEqual(before)
  const list = await get<{ sessions: unknown[] }>(`/api/dashboard/tokens/${id}/sessions`)
  expect(list.sessions).toEqual([])
  const card = await get<{ sessions: number; totalTokens: number }>(
    `/api/dashboard/stats/overview?range=all&token=${id}`,
  )
  expect([card.sessions, card.totalTokens]).toEqual([0, 0])
})
