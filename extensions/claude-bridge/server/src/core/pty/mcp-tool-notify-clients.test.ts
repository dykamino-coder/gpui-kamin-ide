// In-memory HTTP routing only. A session's endpoint can serve several MCP
// clients of one CLI (codex: `bridge` and `bridge_interactive`, the second
// named `?client=interactive`, config-toml.ts): each keeps its own change
// stream, and a change reaches every one of them once.
import { afterEach, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { PtySession } from '../types/pty'

const mocks = vi.hoisted(() => ({ sessions: new Map<string, unknown>() }))
vi.mock('./session-manager', () => ({ getSession: (id: string) => mocks.sessions.get(id), sendMcpCall: vi.fn() }))
vi.mock('./session-ws-sockets', () => ({ getSessionWs: vi.fn() }))
vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))

import { handleMcpGet } from './mcp-http-handler'
import {
  TOOLS_LIST_CHANGED,
  closeToolNotificationStream,
  hasPendingToolNotification,
  notifyToolListChanged,
} from './mcp-tool-notify'

const app = new Hono().get('/mcp/:sessionId', handleMcpGet)
const decoder = new TextDecoder()

function session(id: string): void {
  mocks.sessions.set(id, { id, mcpToken: `token-${id}`, mcpInitialized: true } as unknown as PtySession)
}

const open = (query = '') =>
  app.request(`/mcp/c1${query}`, { headers: { accept: 'text/event-stream', authorization: 'Bearer token-c1' } })

/** Reads until `want` list_changed frames arrived or `ms` passed; whether the stream ended. */
async function read(res: Response, want: number, ms = 5_000): Promise<{ count: number; done: boolean }> {
  const reader = res.body!.getReader()
  let text = ''
  const deadline = Date.now() + ms
  try {
    while (Date.now() < deadline && text.split(TOOLS_LIST_CHANGED).length - 1 < want) {
      const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 20))])
      if (chunk === null) continue
      if (chunk.done) return { count: text.split(TOOLS_LIST_CHANGED).length - 1, done: true }
      text += decoder.decode(chunk.value)
    }
    return { count: text.split(TOOLS_LIST_CHANGED).length - 1, done: false }
  } finally {
    reader.releaseLock()
  }
}

afterEach(() => {
  closeToolNotificationStream('c1')
  mocks.sessions.clear()
})

it('gives each MCP client of a session its own stream and the change on each', async () => {
  session('c1')
  const main = await open()
  const interactive = await open('?client=interactive')
  // Opening the second client's stream leaves the first one open.
  expect(await read(main, 1, 100)).toEqual({ count: 0, done: false })
  expect(notifyToolListChanged('c1')).toBe('sent')
  expect((await read(main, 1)).count).toBe(1)
  expect((await read(interactive, 1)).count).toBe(1)
  // A reconnect of one client replaces only its own stream.
  const again = await open('?client=interactive')
  expect((await read(interactive, 1)).done).toBe(true)
  expect(await read(main, 1, 100)).toEqual({ count: 0, done: false })
  notifyToolListChanged('c1')
  expect((await read(again, 1)).count).toBe(1)
  expect((await read(main, 1)).count).toBe(1)
})

it('keeps a change for a client that is between streams, and only for it', async () => {
  session('c1')
  const main = await open()
  const interactive = await open('?client=interactive')
  await interactive.body!.cancel()
  expect(notifyToolListChanged('c1')).toBe('sent')
  expect((await read(main, 1)).count).toBe(1)
  expect(hasPendingToolNotification('c1')).toBe(true)
  // Its next stream gets the owed change first; the other client owes nothing.
  expect((await read(await open('?client=interactive'), 1)).count).toBe(1)
  expect(hasPendingToolNotification('c1')).toBe(false)
  expect(await read(main, 1, 100)).toEqual({ count: 0, done: false })
})

it('accepts only a plain client name; anything else is the default client', async () => {
  session('c1')
  const odd = await open('?client=../x')
  const main = await open()
  // Same (default) client: the second stream replaced the first.
  expect((await read(odd, 1)).done).toBe(true)
  notifyToolListChanged('c1')
  expect((await read(main, 1)).count).toBe(1)
})
