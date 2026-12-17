import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { createServer, type Server } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import { ConnectionManager } from './kaminide-tab'

// F9 (live acceptance of 1.0.181): messages written in several tabs during one
// outage. Writing in three tabs one after another kept the first message
// waiting longest; with the reconnect backoff (up to 30 s) it waited over a
// minute, and the tab gave it up although its chat came back. A held message
// is the tab's until the server takes it, however long the outage lasts.
// Asserted on what the server received.

interface FakeBridge {
  port: number
  submitted: Array<{ conversationId: string; text: string; id: string }>
  /** Cut every socket and refuse new connections until `open`. */
  cut(): Promise<void>
  open(): Promise<void>
  close(): Promise<void>
}

async function fakeBridge(): Promise<FakeBridge> {
  const submitted: FakeBridge['submitted'] = []
  let http: Server
  let wss: WebSocketServer
  let port = 0
  const listen = async () => {
    http = createServer((req, res) => { req.resume(); res.end('{"ok":true}') })
    wss = new WebSocketServer({ server: http })
    wss.on('connection', (socket: WebSocket) => {
      let conversationId = ''
      socket.on('message', (raw) => {
        const frame = JSON.parse(String(raw))
        if (frame.type === 'session:resume' || frame.type === 'session:create') {
          conversationId = frame.conversationId ?? `fresh-${Math.random()}`
          // One server session per conversation, kept across reconnects.
          socket.send(JSON.stringify({ type: 'session:created', sessionId: `s-${conversationId}`, engine: 'claude' }))
          socket.send(JSON.stringify({ type: 'session:conversation-id', sessionId: `s-${conversationId}`, conversationId }))
        } else if (frame.type === 'session:submitText') {
          submitted.push({ conversationId, text: frame.data, id: frame.submissionId })
          socket.send(JSON.stringify({ type: 'session:submission', sessionId: `s-${conversationId}`, id: frame.submissionId, text: frame.data, state: 'read' }))
        }
      })
    })
    await new Promise<void>((resolve) => http.listen(port, '127.0.0.1', resolve))
    port = (http.address() as { port: number }).port
  }
  const stop = async () => {
    for (const socket of wss.clients) socket.terminate()
    await new Promise<void>((resolve) => wss.close(() => resolve()))
    await new Promise<void>((resolve) => http.close(() => resolve()))
  }
  await listen()
  return { get port() { return port }, submitted, cut: stop, open: listen, close: stop }
}

const managers: ConnectionManager[] = []
let bridge: FakeBridge | undefined
afterEach(async () => {
  vi.useRealTimers()
  for (const m of managers.splice(0)) m.dispose()
  await bridge?.close().catch(() => {})
  bridge = undefined
})

function tab(port: number, id: string, conversationId: string): ConnectionManager {
  const window = { isDestroyed: () => false, webContents: { send: vi.fn() } }
  const m = new ConnectionManager(
    { serverUrl: `ws://127.0.0.1:${port}`, token: 'synthetic', engine: 'claude' } as any,
    window as any,
    id,
    conversationId,
  )
  managers.push(m)
  m.connect()
  return m
}

const until = async (check: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}
const authenticated = (m: ConnectionManager) => m.getExtendedState().status === 'authenticated'

it('delivers the message of every tab written during one long outage', async () => {
  // Real time runs; the outage's long gaps are skipped by moving the clock.
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  bridge = await fakeBridge()
  const tabs = ['a', 'b', 'c'].map((name) => tab(bridge!.port, `tab-${name}`, `conv-${name}`))
  await until(() => tabs.every(authenticated))
  await bridge.cut()
  await vi.advanceTimersByTimeAsync(500)
  // As in the live run: one tab after another, ~25 s apart, the chat back
  // ~15 s after the last one. The first message waits over a minute.
  for (const [i, m] of tabs.entries()) {
    expect(m.submitText(`message ${i}`, `id-${i}`)).toBe(true)
    await vi.advanceTimersByTimeAsync(i < 2 ? 25_000 : 15_000)
  }
  await bridge.open()
  // Each tab comes back at its next reconnect attempt (at most 30 s away).
  for (let s = 0; s < 60 && !(tabs.every(authenticated) && bridge.submitted.length >= 3); s++) await vi.advanceTimersByTimeAsync(1_000)
  expect(tabs.every(authenticated)).toBe(true)
  expect(bridge.submitted.map(({ conversationId, text }) => [conversationId, text]).sort()).toEqual([
    ['conv-a', 'message 0'],
    ['conv-b', 'message 1'],
    ['conv-c', 'message 2'],
  ])
}, 60_000)