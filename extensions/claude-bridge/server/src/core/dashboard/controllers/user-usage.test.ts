import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { UserUsage } from './user-usage'

let dir: string
let app: Hono
let lc: typeof import('../../stats/database/lifecycle')
const at = '2026-12-01T12:00:00.000Z'

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-usage-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.resetModules()
  lc = await import('../../stats/database/lifecycle')
  await lc.initStatsDb()
  const db = await lc.getDb()
  for (const [user, model, count] of [
    ['alice', 'claude-haiku-5-5', 3],
    ['bob', 'claude-opus-5-5', 1],
  ] as const) {
    await db.run(
      `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted) VALUES (?, 'token', ?, ?, 0)`,
      [user, user, at],
    )
    for (let i = 0; i < count; i++)
      await db.run(
        `INSERT INTO jsonl_events (uuid, session_id, timestamp, type, model, message_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
         VALUES (?, ?, ?, 'assistant', ?, ?, 100, 10, 5, 2)`,
        [`${user}-${i}`, user, at, model, `${user}-${i}`],
      )
    await db.run(
      `INSERT INTO otel_metrics (timestamp, metric_name, value, user_name, model, attributes)
       VALUES (?, 'claude_code.token.usage', 7, ?, ?, '{"type":"input"}')`,
      [at, user, model],
    )
  }
  await db.run(`INSERT INTO api_errors (timestamp, session_id, error_type) VALUES (?, 'alice', 'overloaded')`, [at])
  await (await import('../../stats/database/rollup')).startRollupBuild(async () => db)
  app = new Hono()
  ;(await import('./stats')).registerStatsRoutes(app)
}, 60_000)
afterAll(async () => {
  await lc.closeDb()
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

it('gives every user their own requests and models, and the real error count', async () => {
  const body = (await (await app.request('/api/dashboard/stats')).json()) as UserUsage
  expect(body.userRequests).toEqual({ alice: 3, bob: 1 })
  expect(body.userTokens).toEqual({ alice: { input: 321, output: 30 }, bob: { input: 107, output: 10 } })
  expect(body.userModelTokens).toEqual({
    alice: { 'claude-haiku-5-5': { input: 300, output: 30, cacheRead: 15, cacheWrite: 6 } },
    bob: { 'claude-opus-5-5': { input: 100, output: 10, cacheRead: 5, cacheWrite: 2 } },
  })
  expect(body.errors).toBe(1)
})
