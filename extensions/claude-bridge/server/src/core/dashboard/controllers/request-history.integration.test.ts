// INC-2026-0016: the request history lives in three stores (the prompt log and
// the telemetry older versions wrote) whose ids collide. Reading and deleting
// must name the same rows, for the same caller, over the real routes, the real
// auth middleware and a real database of its own.
import 'reflect-metadata'
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api'
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ conn: null as unknown }))
vi.mock('../../stats/database/lifecycle', () => ({ getDb: async () => fixture.conn, getDataDir: () => '' }))
vi.mock('../../auth/dashboard-auth', () => ({
  isDashboardAuthEnabled: () => true,
  validateDashboardSession: async (token: string) => (token === 'admin' ? { id: 'admin' } : null),
  validateCredentials: () => false,
}))
vi.mock('../../auth/tokens', () => ({
  resolveToken: async (token: string) =>
    ({ 'token-a': { userName: 'alice', tokenId: 'a' }, 'token-b': { userName: 'bob', tokenId: 'b' } })[token] ?? null,
}))

import { dashboardAuthMiddleware } from '../../middleware/dashboard-auth'
import { initSchema } from '../../stats/database/schema'
import { registerStatsRoutes } from './stats'
import { registerUserRoutes } from './users'

let instance: DuckDBInstance
let db: DuckDBConnection
let app: Hono
beforeAll(async () => {
  instance = await DuckDBInstance.create(':memory:', { threads: '2', memory_limit: '256MB' })
  fixture.conn = db = await instance.connect()
  await initSchema(db)
  app = new Hono()
  app.use('/api/dashboard/*', dashboardAuthMiddleware)
  registerStatsRoutes(app)
  registerUserRoutes(app)
}, 30_000)
afterAll(() => {
  db.disconnectSync()
  instance.closeSync()
})
beforeEach(async () => {
  for (const table of ['requests', 'otel_events', 'otel_metrics']) await db.run(`DELETE FROM ${table}`)
  for (const user of ['alice', 'bob'])
    for (const [n, status] of ['success', 'error', 'success'].entries()) {
      const at = `2026-09-0${n + 1}T00:00:00Z`
      await db.run(
        `INSERT INTO requests (id, timestamp, endpoint, plugin_id, user_name, status, user_message) VALUES (?, ?, '/v1/messages', 'user', ?, ?, ?)`,
        [`${user}-${n}`, at, user, status, `${user} ${n}`],
      )
      // The numbers of the two telemetry tables repeat each other.
      const id = (user === 'alice' ? 0 : 3) + n + 1
      await db.run(`INSERT INTO otel_events (id, user_name, event_name, timestamp) VALUES (?, ?, 'e', ?)`, [
        id,
        user,
        at,
      ])
      if (n < 2)
        await db.run(
          `INSERT INTO otel_metrics (id, user_name, metric_name, value, timestamp) VALUES (?, ?, 'm', 1, ?)`,
          [id, user, at],
        )
    }
})

const call = (token: string | null, url: string, method = 'GET') =>
  app.request(`/api/dashboard/${url}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} })
const listed = async (token: string, user: string, query = '') =>
  ((await (await call(token, `users/${user}/requests${query}`)).json()) as { id: string }[]).map((row) => row.id)
const left = async (user: string) =>
  Promise.all(
    ['requests', 'otel_events', 'otel_metrics'].map(async (table) =>
      Number(
        (await db.runAndReadAll(`SELECT COUNT(*) AS n FROM ${table} WHERE user_name = ?`, [user])).getRowObjects()[0]!
          .n,
      ),
    ),
  )

it('lists the newest rows of one user, with their status, never another one', async () => {
  expect(await listed('admin', 'alice')).toEqual(['alice-2', 'alice-1', 'alice-0'])
  expect(await listed('token-a', 'alice', '?limit=2')).toEqual(['alice-2', 'alice-1'])
  const rows = (await (await call('admin', 'users/alice/requests')).json()) as { id: string; status: string }[]
  expect(rows.find((row) => row.id === 'alice-1')!.status).toBe('error')
  expect(await listed('admin', 'nobody')).toEqual([])
})

it.each(['admin', 'token-a'])('%s deletes exactly the history of the named user and says how much', async (token) => {
  const deleted = await call(token, 'requests/filter?userName=alice', 'DELETE')
  expect(await deleted.json()).toEqual({ ok: true, deleted: 6, events: 3, metrics: 2, legacy: 3 })
  expect(await listed('admin', 'alice')).toEqual([])
  expect(await left('alice')).toEqual([0, 0, 0])
  expect(await listed('admin', 'bob')).toEqual(['bob-2', 'bob-1', 'bob-0'])
  expect(await left('bob')).toEqual([3, 3, 2])
})

it('refuses a caller without the right, and a filter it cannot apply, before anything is deleted', async () => {
  const refused: [string | null, string, string, number][] = [
    [null, 'requests/filter?userName=alice', 'DELETE', 401],
    ['stale-session', 'requests/filter?userName=alice', 'DELETE', 401],
    ['token-b', 'requests/filter?userName=alice', 'DELETE', 403],
    ['token-b', 'users/alice/requests', 'GET', 403],
    ['token-a', 'requests', 'DELETE', 403],
    [null, 'requests', 'DELETE', 401],
    ['admin', 'requests/filter', 'DELETE', 400],
    ['admin', 'requests/filter?userName=alice&status=error', 'DELETE', 400],
    ['admin', 'requests/filter?userName=alice&endpoint=/unknown', 'DELETE', 400],
  ]
  for (const [token, url, method, status] of refused)
    expect((await call(token, url, method)).status, `${token} ${method} ${url}`).toBe(status)
  expect([await left('alice'), await left('bob')]).toEqual([
    [3, 3, 2],
    [3, 3, 2],
  ])
})

it('clears every store at once for the administrator', async () => {
  expect(await (await call('admin', 'requests', 'DELETE')).json()).toEqual({ ok: true })
  expect([await left('alice'), await left('bob')]).toEqual([
    [0, 0, 0],
    [0, 0, 0],
  ])
})
