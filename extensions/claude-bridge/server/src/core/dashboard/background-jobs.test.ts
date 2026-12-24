import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

// `claude auth status` as the CLI answers it; every call is one Claude process.
const claude = vi.hoisted(() => ({ runs: 0, fails: false }))
vi.mock('child_process', async (original) => ({
  ...(await original<typeof import('child_process')>()),
  execFile: (_file: string, _args: string[], _options: unknown, done: (e: Error | null, out?: unknown) => void) => {
    claude.runs++
    if (claude.fails) done(new Error('claude does not start'))
    else done(null, { stdout: JSON.stringify({ loggedIn: true, email: 'user@example.test' }), stderr: '' })
  },
}))
vi.mock('../engine/cli-status', () => ({ engineCliStatus: async () => ({ version: '2.1.354' }) }))

const MINUTE = 60_000
let server: http.Server
let url: string
let health: typeof import('./controllers/health-check')
const request = vi.fn()
const sockets: WebSocket[] = []

beforeAll(async () => {
  vi.stubGlobal('fetch', request)
  // The dashboard's sign-in must not matter: the check is not an HTTP request.
  vi.stubEnv('DASHBOARD_USER', 'admin')
  vi.stubEnv('DASHBOARD_PASSWORD', 'secret')
  health = await import('./controllers/health-check')
  const ws = await import('../server/ws')
  server = http.createServer()
  ws.attachWebSocket(server)
  ws.installUpgradeHandler(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws/dashboard`
})
beforeEach(() => {
  claude.runs = 0
  claude.fails = false
})
afterAll(() => {
  for (const socket of sockets) socket.terminate()
  server.close()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

interface Frame {
  type: string
  data: { sdk?: boolean; health?: { sdk?: boolean } }
}
async function open(): Promise<{ frames: Frame[]; close: () => Promise<void> }> {
  const socket = new WebSocket(url)
  sockets.push(socket)
  const frames: Frame[] = []
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw)) as Frame))
  await new Promise((resolve) => socket.once('open', resolve))
  await vi.waitFor(() => expect(frames.some((f) => f.type === 'init')).toBe(true))
  return {
    frames,
    close: async () => {
      const gone = new Promise((resolve) => socket.once('close', resolve))
      socket.close()
      await gone
      // The server's side of the same close.
      await new Promise((resolve) => setImmediate(resolve))
    },
  }
}

it('checks Claude only while a dashboard is connected, and not through its own HTTP API', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  await vi.advanceTimersByTimeAsync(60 * MINUTE)
  expect(claude.runs).toBe(0)

  const first = await open()
  await vi.waitFor(() => expect(first.frames.some((f) => f.type === 'health:updated' && f.data.sdk)).toBe(true))
  expect(claude.runs).toBe(1)

  // A second tab, and a reload within 15 minutes, use the same answer.
  const second = await open()
  await first.close()
  await second.close()
  const reload = await open()
  expect(claude.runs).toBe(1)

  await vi.advanceTimersByTimeAsync(16 * MINUTE)
  expect(claude.runs).toBe(2)

  await reload.close()
  await vi.advanceTimersByTimeAsync(120 * MINUTE)
  expect(claude.runs).toBe(2)
  expect(request).not.toHaveBeenCalled()
})

it('shares one check between concurrent callers and does not keep a failure', async () => {
  claude.fails = true
  const [a, b] = await Promise.all([health.checkHealth(true), health.checkHealth(true)])
  expect(a).toMatchObject({ ok: false, health: { sdk: false, error: 'claude does not start' } })
  expect(b).toBe(a)
  expect(claude.runs).toBe(1)
  claude.fails = false
  expect(await health.checkHealth(true)).toMatchObject({ ok: true, health: { sdk: true, cliVersion: '2.1.354' } })
})
