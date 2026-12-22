import 'reflect-metadata'
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { initSchema } from './schema'
import { writeSessionToken } from './session-owners'
import { drainRollup } from './rollup'
import { statsWriteDepth } from './write-lock'
import type { PtySession, SessionConfig } from '../../types/pty'
// Loaded with the file, not inside a test: the session wiring pulls in most of
// the server, and a cold load of it takes seconds on Windows, which must not
// count against a test's own time. vi.mock above is hoisted over these imports.
import { attachSessionJsonlWatcher } from '../../pty/session-jsonl-wiring'
import { registerStatsRoutes } from '../../dashboard/controllers/stats'
import { sweepOneByPath } from '../jsonl-sweeper'

const state = vi.hoisted(() => ({
  db: undefined as unknown as DuckDBConnection,
  discovered: undefined as unknown as (id: string) => void,
  // Settled when a discovery's owner write has finished: the watcher callback
  // writes in the background, and the rollup mark is its last step.
  ownerWrites: [] as Array<() => void>,
}))
vi.mock('./rollup', async (importOriginal) => {
  const real = await importOriginal<typeof import('./rollup')>()
  return {
    ...real,
    markRollupSessionsDirty: async (...args: Parameters<typeof real.markRollupSessionsDirty>) => {
      try {
        return await real.markRollupSessionsDirty(...args)
      } finally {
        state.ownerWrites.shift()?.()
      }
    },
  }
})
/** Run a discovery and wait for its owner write and the rollup it triggers,
 *  however long the machine takes. */
async function discovered(id: string) {
  const written = new Promise<void>((resolve) => state.ownerWrites.push(resolve))
  state.discovered(id)
  await written
  // The mark schedules a rollup drain (debounced): run it now, so no writer is
  // left behind this discovery when the test checks the write queue.
  await drainRollup()
}
vi.mock('./lifecycle', () => ({ getDb: async () => state.db, getDbBackground: async () => state.db }))
vi.mock('../../pty/session-manager', () => ({ getAllSessions: () => [] }))
vi.mock('../../logging/lifecycle', () => ({ lifecycleLog: vi.fn() }))
vi.mock('../../pty/jsonl-watcher', () => ({
  JsonlWatcher: class {
    constructor(...args: unknown[]) {
      state.discovered = args[5] as (id: string) => void
    }
    start() {}
  },
}))

let instance: DuckDBInstance
let dir: string
beforeEach(async () => {
  instance = await DuckDBInstance.create(':memory:')
  state.db = await instance.connect()
  await initSchema(state.db)
  dir = mkdtempSync(join(tmpdir(), 'session-owner-writers-'))
})
afterEach(async () => {
  state.ownerWrites.length = 0
  await drainRollup()
  state.db.disconnectSync()
  instance.closeSync()
  rmSync(dir, { recursive: true, force: true })
})

async function owners() {
  return (
    await state.db.runAndReadAll('SELECT user_name, sessions FROM session_owners ORDER BY user_name')
  ).getRowObjects()
}

it('maintains owners through actual transcript discovery, duplicate discovery and HTTP deletion', async () => {
  const session = {
    id: 'pty',
    ws: { readyState: 3 },
    tokenId: 'synthetic-token',
    userName: 'alice',
    settingsDir: dir,
  } as PtySession
  attachSessionJsonlWatcher(session, {} as SessionConfig, 0, { recordCompactLink() {} })
  const discover = async (id: string) => {
    await discovered(id)
    expect(await owners()).toEqual([{ user_name: 'alice', sessions: 1n }])
    expect(statsWriteDepth()).toBe(0)
  }
  await discover('conversation')
  await discover('conversation')

  const app = new Hono()
  registerStatsRoutes(app)
  for (let i = 0; i < 2; i++) {
    expect((await app.request('/api/dashboard/sessions/conversation', { method: 'DELETE' })).status).toBe(200)
    expect(await owners()).toEqual([])
  }
})

it('heals an unattributed session through the real watcher callback', async () => {
  await writeSessionToken(state.db, 'legacy', () =>
    state.db.run(`INSERT INTO session_tokens
    (session_id, token_id, user_name, created_at) VALUES ('legacy', '', '', '2026-01-01')`),
  )
  attachSessionJsonlWatcher(
    { id: 'pty', ws: { readyState: 3 }, tokenId: 'synthetic-token', userName: 'bob', settingsDir: dir } as PtySession,
    {} as SessionConfig,
    0,
    { recordCompactLink() {} },
  )
  await discovered('legacy')
  expect(await owners()).toEqual([{ user_name: 'bob', sessions: 1n }])
  expect(statsWriteDepth()).toBe(0)
})

it('maintains the same roster when the JSONL sweeper discovers the session first', async () => {
  await state.db.run(`INSERT INTO api_tokens (id, name, plugin_id, token, created_at)
    VALUES ('synthetic-token', 'carol', 'fixture', 'synthetic-only', '2026-01-01')`)
  const project = join(dir, 'projects', 'bridge-synthetic-token')
  mkdirSync(project, { recursive: true })
  const file = join(project, 'swept.jsonl')
  writeFileSync(
    file,
    JSON.stringify({
      type: 'user',
      uuid: 'u',
      timestamp: '2026-01-01',
      message: { role: 'user', content: 'synthetic' },
    }) + '\n',
  )
  expect((await sweepOneByPath(file)).inserted).toBe(1)
  expect(await owners()).toEqual([{ user_name: 'carol', sessions: 1n }])
  expect((await sweepOneByPath(file)).inserted).toBe(0)
  expect(await owners()).toEqual([{ user_name: 'carol', sessions: 1n }])

  // Only the watcher knows the full client path. A later resume elsewhere
  // must not move the old transcript into another project's tool scope.
  for (const [tokenId, cwd, expected] of [
    ['other-token', '/work/unrelated', null],
    ['synthetic-token', '/work/app_one', '/work/app_one'],
    ['synthetic-token', '/work/app/one', '/work/app_one'],
  ] as const) {
    attachSessionJsonlWatcher(
      { id: 'pty', ws: { readyState: 3 }, tokenId, userName: 'carol', settingsDir: dir } as PtySession,
      { cwd } as SessionConfig,
      0,
      { recordCompactLink() {} },
    )
    await discovered('swept')
    const row = await state.db.runAndReadAll("SELECT token_id, cwd FROM session_tokens WHERE session_id = 'swept'")
    expect(row.getRowObjects()).toEqual([{ token_id: 'synthetic-token', cwd: expected }])
  }
  expect(await owners()).toEqual([{ user_name: 'carol', sessions: 1n }])
})
