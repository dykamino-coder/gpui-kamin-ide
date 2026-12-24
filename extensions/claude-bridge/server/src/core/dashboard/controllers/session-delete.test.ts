import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { DuckDBConnection } from '@duckdb/node-api'

// The dashboard's delete button against the real files of a chat and the real
// database: it removes what conversation.delete removes, never a chat in use.

const TOKEN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const at = '2026-12-01T12:00:00.000Z'
let home: string
let app: Hono
let db: DuckDBConnection
let lc: typeof import('../../stats/database/lifecycle')
let core: typeof import('../../pty/session-core')
let archive: typeof import('../../pty/transcript-archive')
let slugDirOf: typeof import('../../conversation/native-paths').slugDirOf

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-delete-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.spyOn(process, 'cwd').mockReturnValue(home)
  vi.resetModules()
  lc = await import('../../stats/database/lifecycle')
  await lc.initStatsDb()
  db = await lc.getDb()
  core = await import('../../pty/session-core')
  archive = await import('../../pty/transcript-archive')
  ;({ slugDirOf } = await import('../../conversation/native-paths'))
  await (await import('../../stats/database/rollup')).startRollupBuild(async () => db)
  app = new Hono()
  ;(await import('./stats')).registerStatsRoutes(app)
  ;(await import('./users')).registerUserRoutes(app)
}, 60_000)
afterEach(() => core.sessions.clear())
afterAll(async () => {
  await (await import('../../stats/database/rollup')).drainRollup(async () => db)
  await lc.closeDb()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

const idOf = (n: number) => `11111111-2222-3333-4444-${String(n).padStart(12, '0')}`
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

/** A chat that switched engines once: its own folder, transcript, archive and
 *  the second engine's folder, journal and archive. */
async function chat(n: number) {
  const id = idOf(n)
  const nativeId = idOf(n + 500)
  const dir = path.join(home, '.claude', 'bridge-sessions', TOKEN, `chat-${n}`)
  const second = path.join(home, '.claude', 'bridge-sessions', TOKEN, `chat-${n}-second`)
  const line = (uuid: string) =>
    JSON.stringify({
      type: 'assistant',
      uuid,
      timestamp: at,
      message: { id: uuid, model: 'claude-haiku-5-5', content: [], usage: { input_tokens: 1000, output_tokens: 100 } },
    }) + '\n'
  const transcript = path.join(slugDirOf(dir), `${id}.jsonl`)
  const native = path.join(slugDirOf(second), `${nativeId}.jsonl`)
  write(transcript, line(`${id}-a`))
  write(native, line(`${nativeId}-a`))
  const segment = (settingsDir: string, native: string) => ({
    engine: 'claude',
    nativeId: native,
    settingsDir,
    model: null,
    startedAt: at,
    pump: { offset: 0 },
  })
  write(
    path.join(dir, 'conversation.json'),
    JSON.stringify({
      version: 1,
      id,
      dir,
      createdAt: at,
      active: 1,
      segments: [segment(dir, id), segment(second, nativeId)],
    }),
  )
  write(path.join(second, 'settings.json'), '{}')
  await archive.archiveTranscript(transcript, id)
  await archive.archiveTranscript(native, nativeId)
  await db.run(
    `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted) VALUES (?, ?, 'alice', ?, 0)`,
    [id, TOKEN, at],
  )
  await (await import('../../stats/jsonl-sweeper')).sweepOneByPath(transcript)
  // Transcript paths are POSIX in the container; the route looks them up so.
  await db.run(`UPDATE jsonl_offsets SET file_path = replace(file_path, '\\', '/')`)
  const kept = () =>
    [dir, second, transcript, native, archive.archivedTranscriptPath(id)!, archive.archivedTranscriptPath(nativeId)!]
      .filter((file) => fs.existsSync(file))
      .map((file) => path.relative(home, file))
  expect(kept()).toHaveLength(6)
  return { id, dir, kept }
}
const get = async <T>(url: string) => (await (await app.request(url)).json()) as T
const remove = async (id: string) => {
  const answer = await app.request(`/api/dashboard/sessions/${id}?rmFile=1`, { method: 'DELETE' })
  return { status: answer.status, body: await answer.json() }
}
const listed = async (id: string) =>
  (await get<{ sessions: Array<{ sessionId: string }> }>('/api/dashboard/tokens/alice/sessions')).sessions.some(
    (s) => s.sessionId === id,
  )
const spent = async () =>
  (await get<Array<{ userName: string; cost: number }>>('/api/dashboard/users')).find((u) => u.userName === 'alice')!
    .cost
it('removes the whole chat, keeps what it cost, and a repeat is harmless', async () => {
  const { id, kept } = await chat(1)
  await (await import('../../stats/database/rollup')).drainRollup(async () => db)
  const cost = await spent()
  expect(cost).toBeGreaterThan(0)
  expect(await listed(id)).toBe(true)

  expect(await remove(id)).toMatchObject({ status: 200, body: { ok: true, softDeleted: true, fileRemoved: true } })
  expect(kept()).toEqual([])
  expect(await listed(id)).toBe(false)
  expect(await spent()).toBe(cost)

  expect(await remove(id)).toMatchObject({ status: 200, body: { ok: true, softDeleted: false, fileRemoved: false } })
  expect(await spent()).toBe(cost)
})

it('refuses a chat that is open, says why, and changes nothing', async () => {
  const { id, kept } = await chat(2)
  core.sessions.set('live', { id: 'live', tokenId: TOKEN, cliConversationId: id } as never)
  expect(await remove(id)).toEqual({
    status: 409,
    body: { error: 'This conversation is open in a chat; close the chat and try again.', code: 'active' },
  })
  expect(kept()).toHaveLength(6)
  expect(await listed(id)).toBe(true)
}, 15_000)

it('after conversation.delete only the statistics row is left to remove', async () => {
  const { id, kept } = await chat(3)
  await core.deleteSessionByConversationId(id, 'alice', TOKEN)
  expect(kept()).toEqual([])
  expect(await remove(id)).toMatchObject({ status: 200, body: { ok: true, softDeleted: true, fileRemoved: false } })
  expect(await listed(id)).toBe(false)
})

it('answers 404 for a chat the server does not know, and creates nothing', async () => {
  const answer = { status: 404, body: { error: 'There is no such chat on the server.', code: 'not-found' } }
  expect(await remove(idOf(99))).toEqual(answer)
  const unlist = await app.request(`/api/dashboard/sessions/${idOf(99)}`, { method: 'DELETE' })
  expect({ status: unlist.status, body: await unlist.json() }).toEqual(answer)
  expect(await listed(idOf(99))).toBe(false)
})
