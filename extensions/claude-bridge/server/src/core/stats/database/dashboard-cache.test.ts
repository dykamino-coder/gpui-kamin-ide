import { testDirectorySync } from '../../../../test-support/test-directory.mts'
import 'reflect-metadata'
import { DuckDBConnection } from '@duckdb/node-api'
import { Hono } from 'hono'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../jsonl-sweeper', () => ({ sweepAll: async () => ({ files: 0, inserted: 0 }) }))

const app = new Hono()
const dir = testDirectorySync(join(tmpdir(), 'bridge-stats-window-'))
vi.spyOn(process, 'cwd').mockReturnValue(dir)
vi.resetModules()
// Load the controller graph before timing the database fixture. Its cold
// transforms are unrelated to cache expiry and must use this fixture's cwd.
const db = await import('./lifecycle')
const rollup = await import('./rollup')
const stats = await import('../../dashboard/controllers/stats')
const users = await import('../../dashboard/controllers/users')
const { engineAdminDeps } = await import('../../dashboard/controllers/engines')
stats.registerStatsRoutes(app)
users.registerUserRoutes(app)
const clear = stats.clearOverviewCache
let preparing: Promise<void> | undefined
const start = Date.parse('2026-01-08T00:59:59Z')

beforeAll(() => (preparing = prepare()))

async function prepare() {
  const conn = await db.initStatsDb()
  await conn.run(`INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted)
    VALUES ('one', 'key', 'alice', '2026-01-01T00:10:00Z', 0)`)
  await conn.run(`INSERT INTO jsonl_events (uuid, session_id, timestamp, type, model, input_tokens, output_tokens,
      cache_read_tokens, cache_write_tokens, cache_write_1h_tokens, message_id, token_id, is_subagent, engine)
    VALUES ('event', 'one', '2026-01-01T00:10:00Z', 'assistant', 'gpt-5.5', 17, 0, 0, 0, 0, 'msg', 'key', 0, 'codex')`)
  await rollup.startRollupBuild(async () => conn)
}

beforeEach(() => clear())
afterAll(async () => {
  // A hook deadline does not cancel native work. Closing its instance while
  // prepare is still executing can crash the worker instead of reporting it.
  await preparing?.catch(() => {})
  await db.closeDb()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

async function get(path: string) {
  const response = await app.request('/api/dashboard/' + path)
  expect(response.status).toBe(200)
  return response.json() as Promise<any>
}

it.each(['stats/timeseries?period=hour', 'stats/overview?agg=hm'])('shares concurrent misses for %s', async (path) => {
  const reads = vi.spyOn(DuckDBConnection.prototype, 'runAndReadAll')
  const start = Date.parse('2026-01-08T00:10:00Z')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
  try {
    const results = await Promise.all(Array.from({ length: 8 }, () => get(path)))
    const burst = reads.mock.calls.length
    expect(burst).toBeGreaterThan(0)
    reads.mockClear()
    clock.mockReturnValue(start + 29_999)
    const cached = await get(path)
    expect(reads).not.toHaveBeenCalled()
    for (const result of results) expect(result).toEqual(cached)
    clock.mockReturnValue(start + 30_000)
    expect(await get(path)).toEqual(cached)
    expect(burst).toBe(reads.mock.calls.length)
  } finally {
    clock.mockRestore()
    reads.mockRestore()
  }
})

it('expires elapsed hours in the roster even with no new events', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
  try {
    expect((await get('users'))[0].periodTokens).toEqual({ d7: 17, d30: 17 })
    clock.mockReturnValue(start + 1000)
    expect((await get('users'))[0].periodTokens).toEqual({ d7: 0, d30: 17 })
    clock.mockReturnValue(start + 1000 + 23 * 86_400_000)
    expect((await get('users'))[0].periodTokens).toEqual({ d7: 0, d30: 0 })
  } finally {
    clock.mockRestore()
  }
})

it('changes the poll revision as the seven-day window moves forward', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
  try {
    const url = 'stats/users-overview?range=7d'
    const first = await get(url)
    expect(first.cards['*'].assistantMessages).toBe(1)
    const poll = url + '&rev=' + encodeURIComponent(first.revision)
    expect((await get(poll)).unchanged).toBe(true)
    clock.mockReturnValue(start + 1000)
    const next = await get(poll)
    expect(next.revision).not.toBe(first.revision)
    expect(next.cards['*'].assistantMessages).toBe(0)
  } finally {
    clock.mockRestore()
  }
})

it.each(['tz=Asia/Kathmandu', 'tzOffset=-345'])('refreshes the heatmap at viewer midnight for %s', async (zone) => {
  const midnight = Date.parse('2026-01-08T18:15:00Z')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(midnight - 1)
  try {
    const url = 'stats/users-overview?range=all&' + zone
    const first = await get(url)
    expect(first.cards.alice.models[0]).toMatchObject({ name: 'gpt-5.5', engine: 'codex', pct: 100 })
    clock.mockReturnValue(midnight)
    const next = await get(url + '&rev=' + encodeURIComponent(first.revision))
    expect(next.revision).not.toBe(first.revision)
    expect(next.cards.alice.favoriteModel).toBe('gpt-5.5')
  } finally {
    clock.mockRestore()
  }
})

it('counts only the answering models of the requested engine in one query', async () => {
  const reads = vi.spyOn(DuckDBConnection.prototype, 'runAndReadAll')
  try {
    expect(await engineAdminDeps.historyModels('codex')).toBe(1)
    expect(reads).toHaveBeenCalledOnce()
    expect(await engineAdminDeps.historyModels('claude')).toBe(0)
  } finally {
    reads.mockRestore()
  }
})

it('shares the UTC heatmap across equivalent zone inputs and keeps other offsets separate', async () => {
  const reads = vi.spyOn(DuckDBConnection.prototype, 'runAndReadAll')
  try {
    const url = 'stats/users-overview?range=all'
    const utc = await get(url + '&tz=UTC&tzOffset=90')
    expect(reads.mock.calls.some(([sql]) => sql.includes('AS odd'))).toBe(false)
    reads.mockClear()
    expect(await get(url + '&tzOffset=0')).toEqual(utc)
    expect(reads).not.toHaveBeenCalled()
    await get(url + '&tz=Invalid/Zone&tzOffset=90')
    expect(reads).toHaveBeenCalled()
  } finally {
    reads.mockRestore()
  }
})
