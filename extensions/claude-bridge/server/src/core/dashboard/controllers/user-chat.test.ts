import 'reflect-metadata'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

let dir: string
let app: Hono
let lc: typeof import('../../stats/database/lifecycle')
let crud: typeof import('../../stats/database/crud')

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bridge-user-chat-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.resetModules()
  lc = await import('../../stats/database/lifecycle')
  crud = await import('../../stats/database/crud')
  await lc.initStatsDb()
  app = new Hono()
  ;(await import('./user-chat')).registerUserChatRoutes(app)
  await sent('alice', 1, 'first')
  await sent('alice', 2, 'second')
  await sent('alice', 3, 'a follow-up of the agent', false)
  await sent('bob', 4, 'not hers')
}, 60_000)
afterAll(async () => {
  await lc.closeDb()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const sent = (userName: string, minute: number, userMessage: string, isUserRequest = true) =>
  crud.insertRequest({
    id: `${userName}-${minute}`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, minute)),
    endpoint: 'pty',
    method: 'INPUT',
    model: '',
    pluginId: 'pty',
    userName,
    durationMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    toolsUsed: [],
    status: 'success',
    statusCode: 200,
    isUserRequest,
    userMessage,
  })
const messages = async (url: string) =>
  ((await (await app.request(url)).json()) as Array<{ userMessage: string }>).map((row) => row.userMessage)

it("exports what a user typed, newest first, and nobody else's", async () => {
  expect(await messages('/api/dashboard/user-chat/alice')).toEqual(['second', 'first'])
  expect(await messages('/api/dashboard/user-chat/alice?limit=1')).toEqual(['second'])
  expect(await messages('/api/dashboard/user-chat/carol')).toEqual([])
})

it('lists every request of a user and deletes only theirs', async () => {
  expect(await messages('/api/dashboard/users/alice/requests')).toHaveLength(3)
  expect(await crud.deleteUserRequests('alice')).toBe(3)
  expect(await crud.deleteUserRequests('alice')).toBe(0)
  expect(await messages('/api/dashboard/users/bob/requests')).toEqual(['not hers'])
})
