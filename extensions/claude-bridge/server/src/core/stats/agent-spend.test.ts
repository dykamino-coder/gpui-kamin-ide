import 'reflect-metadata'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { DuckDBConnection } from '@duckdb/node-api'
import type { CostSeries, EngineSpend } from '@kamin/bridge-contracts/engine-spend'

let dir: string
let db: DuckDBConnection
let app: Hono
let lc: typeof import('./database/lifecycle')
let rollup: typeof import('./database/rollup')
let sweeper: typeof import('./jsonl-sweeper')
let owners: typeof import('./database/session-owners')
let n = 0
let user = ''
const now = Date.now()
const at = (minute: number) => new Date(now - 3_600_000 + minute * 60_000).toISOString()

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bridge-agents-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.resetModules()
  lc = await import('./database/lifecycle')
  rollup = await import('./database/rollup')
  sweeper = await import('./jsonl-sweeper')
  owners = await import('./database/session-owners')
  await lc.initStatsDb()
  db = await lc.getDb()
  await db.run(
    `INSERT INTO api_tokens (id, name, plugin_id, token, created_at) VALUES ('tok-proxied', 'proxied', 'plugin', 'synthetic', '${at(0)}')`,
  )
  await rollup.startRollupBuild(async () => db)
  app = new Hono()
  ;(await import('../dashboard/controllers/users')).registerUserRoutes(app)
  ;(await import('../dashboard/controllers/costs')).registerCostRoutes(app)
  ;(await import('../dashboard/controllers/stats')).registerStatsRoutes(app)
}, 60_000)
beforeEach(() => {
  user = `user-${++n}`
})
afterAll(async () => {
  await rollup.drainRollup(async () => db)
  await lc.closeDb()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

// One request of 1M input tokens: the amounts below are the models' list prices.
const M = 1_000_000
const claude = (id: string, minute: number, model = 'claude-sonnet-5') => ({
  type: 'assistant',
  uuid: `${user}-${id}`,
  timestamp: at(minute),
  message: { id: `m-${user}-${id}`, model, content: [], usage: { input_tokens: M, output_tokens: 0 } },
})
const engine = (name: string, id: string, minute: number, model?: string) => ({
  type: 'system',
  subtype: 'api_usage',
  engine: name,
  uuid: `${user}-${id}`,
  timestamp: at(minute),
  usage: { input_tokens: M, output_tokens: 0 },
  ...(model ? { model } : {}),
})
const own = (chat: string) =>
  owners.writeSessionToken(db, chat, () =>
    db.run(
      `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted) VALUES (?, 'token', ?, ?, 0)`,
      [chat, user, at(0)],
    ),
  )
async function sweep(session: string, lines: object[], parent: string | null = null, slug = 'project'): Promise<void> {
  const folder = parent ? join(dir, slug, parent, 'subagents') : join(dir, slug)
  mkdirSync(folder, { recursive: true })
  const file = join(folder, `${session}.jsonl`)
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
  await sweeper.sweepOneByPath(file, !!parent, parent)
  await rollup.drainRollup(async () => db)
}
interface Row {
  userName: string
  totalInputs: number
  costs: Record<string, EngineSpend>
}
const get = async <T>(url: string) => (await (await app.request(url)).json()) as T
const row = async () => (await get<Row[]>('/api/dashboard/users')).find((r) => r.userName === user)!
const usd = async (name: string) => (await row())?.costs[name]?.usd ?? 0

it.each([
  ['claude', () => claude('main', 1), () => claude('agent', 2), 'claude-sonnet-5'],
  ['codex', () => engine('codex', 'main', 1, 'gpt-5.5'), () => engine('codex', 'agent', 2, 'gpt-5.5'), 'gpt-5.5'],
  // A Codex subagent started without a model runs its parent's.
  ['codex', () => engine('codex', 'main', 1, 'gpt-5.5'), () => engine('codex', 'agent', 2), 'gpt-5.5'],
])("a %s subagent's usage is its chat owner's, once", async (name, main, agent, model) => {
  const chat = `${user}-chat`
  await own(chat)
  await sweep(chat, [{ type: 'user', uuid: `${user}-u`, timestamp: at(0), message: { content: 'hi' } }, main()])
  const alone = await usd(name)
  const before = await row()
  const seriesUrl = '/api/dashboard/costs?range=7d'
  const all = (s: CostSeries) => s.engines[name]?.usd ?? 0
  const chart = all(await get<CostSeries>(seriesUrl))
  expect(alone).toBeGreaterThan(0)
  await sweep(
    `agent-${user}`,
    [{ type: 'user', uuid: `${user}-au`, timestamp: at(1), message: { content: 'task' } }, agent()],
    chat,
  )
  expect(await usd(name)).toBeCloseTo(2 * alone, 9)
  expect(all(await get<CostSeries>(seriesUrl)) - chart).toBeCloseTo(alone, 9)
  // Usage grows; the chat list, the message counts and the context do not.
  expect((await row()).totalInputs).toBe(before.totalInputs)
  const list = await get<{ sessions: Array<{ sessionId: string }> }>(`/api/dashboard/tokens/${user}/sessions`)
  expect(list.sessions).toHaveLength(1)
  const card = await get<{ models: Array<{ name: string; in: number }>; sessions: number; assistantMessages: number }>(
    `/api/dashboard/stats/overview?range=all&token=${user}`,
  )
  expect(card).toMatchObject({ sessions: 1, assistantMessages: 1, models: [{ name: model, in: 2 * M }] })
})

it('leaves out subagents of an engine whose own cost may already hold them', async () => {
  const chat = `${user}-chat`
  await own(chat)
  await sweep(chat, [engine('antigravity', 'main', 1, 'gemini-3.1-pro')])
  const before = await row()
  await sweep(`agent-${user}`, [engine('antigravity', 'agent', 2, 'gemini-3.1-pro')], chat)
  expect(await row()).toEqual(before)
})

it('counts a subagent read before its chat has an owner, and keeps it after the chat is deleted', async () => {
  const chat = `${user}-chat`
  await sweep(`agent-${user}`, [claude('agent', 2)], chat)
  expect(await row()).toBeUndefined()
  await own(chat)
  await rollup.drainRollup(async () => db)
  const alone = await usd('claude')
  expect(alone).toBeGreaterThan(0)
  await owners.writeSessionToken(db, chat, () =>
    db.run('UPDATE session_tokens SET deleted = 1 WHERE session_id = ?', [chat]),
  )
  await rollup.drainRollup(async () => db)
  const [totals] = (
    await db.runAndReadAll('SELECT SUM(input_tokens) AS n FROM stats_user_model WHERE u = ?', [user])
  ).getRowObjects()
  expect(Number(totals!.n)).toBe(M)
})

it("counts a subagent's request once when the proxy saw it first", async () => {
  // The folder names the token, so the sweep itself gives the chat its owner.
  user = 'proxied'
  const folder = 'project-tok-proxied'
  const chat = 'proxied-chat'
  await sweep(chat, [claude('main', 1)], null, folder)
  const alone = await usd('claude')
  expect(alone).toBeGreaterThan(0)
  const { recordProxyUsage } = await import('./proxy-usage')
  const seen = { ...claude('agent', 2), isSidechain: true } as unknown as Parameters<typeof recordProxyUsage>[0]
  await recordProxyUsage(seen, { sessionId: chat, tokenId: 'tok-proxied', userName: user })
  await rollup.drainRollup(async () => db)
  expect(await usd('claude')).toBeCloseTo(2 * alone, 9)
  await sweep('agent-proxied', [claude('agent', 2)], chat, folder)
  expect(await usd('claude')).toBeCloseTo(2 * alone, 9)
})
