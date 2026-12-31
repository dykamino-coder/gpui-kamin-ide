// What a shell's session survives: a listener that throws, a refused token,
// and a link that goes silent with a message in flight (a half-open socket
// after sleep or a NAT drop; no close ever arrives).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  BridgeSession,
  HEARTBEAT_DEAD_MS,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_QUIET_MS,
  INVALID_TOKEN_NOTICE,
  type SubmissionUpdate,
  webSocketPort,
  type WebSocketLike,
} from '../host.js'
import { fakeSockets } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function session(options: { conversationId?: string; ping?: boolean } = {}) {
  const net = fakeSockets({ ping: options.ping })
  const chat = new BridgeSession({ serverUrl: 'http://h', token: 't', cwd: '/w', socket: net.factory, ...options })
  return { chat, net }
}

it('a throwing listener is reported; the session still confirms, sends held messages and keeps its socket', async () => {
  const { chat, net } = session({ conversationId: 'c' })
  const errors: unknown[] = []
  chat.onListenerError((error) => errors.push(error))
  chat.onState((state) => {
    if (state.status === 'authenticated') throw new Error('consumer bug')
  })
  chat.onReceipt(() => {
    throw new Error('consumer bug in receipts')
  })
  chat.connect()
  // Held while connecting, sent once the session is confirmed.
  const id = chat.submit('held')
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  expect(net.latest().last('session:submitText')).toMatchObject({ data: 'held', submissionId: id })
  net.latest().frame({ type: 'session:submission', id, text: 'held', state: 'read' })
  expect(net.latest().closed).toBeNull()
  const messages = errors.map((error) => (error as Error).message)
  expect(messages).toContain('consumer bug')
  expect(messages).toContain('consumer bug in receipts')
  // The establish watchdog was cleared: nothing drops the socket later.
  await vi.advanceTimersByTimeAsync(60_000)
  expect(net.sockets).toHaveLength(1)
  chat.close()
})

it('without an error listener a throwing listener goes to console.error', () => {
  const { chat, net } = session()
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  chat.onMessage(() => {
    throw new Error('boom')
  })
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  expect(logged).toHaveBeenCalledWith(expect.stringContaining('boom'))
  expect(chat.state.status).toBe('authenticated')
  chat.close()
})

it('a refused token is terminal until the shell supplies a new one', async () => {
  const { chat, net } = session()
  chat.connect()
  const ready = chat.ready()
  net.latest().open()
  net.latest().drop(4001, 'Invalid token')
  await expect(ready).rejects.toThrow(INVALID_TOKEN_NOTICE)
  expect(chat.state).toMatchObject({ status: 'error', refusal: 'invalid-token', closeCode: 4001 })
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(net.sockets).toHaveLength(1)
  chat.reauthenticate('t2')
  net.latest().open()
  expect(net.latest().last('session:create')).toMatchObject({ token: 't2' })
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  expect(chat.state).toEqual({ status: 'authenticated', sessionId: 's1' })
  chat.close()
})

it('a silent link with a message in flight is dropped within the dead window and the message is re-sent once', async () => {
  const { chat, net } = session({ conversationId: 'c' })
  const rows: SubmissionUpdate[] = []
  chat.onReceipt((row) => rows.push(row))
  chat.connect()
  net.latest().open()
  expect(net.latest().last('session:ping')).toBeDefined()
  net.latest().frame({ type: 'session:pong' })
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  net.latest().frame({ type: 'session:submission', sessionId: 's1', id: '', known: [], receiptWindow: 'first' })
  const id = chat.submit('in flight')!
  const first = net.latest()
  expect(first.last('session:submitText')).toMatchObject({ submissionId: id })
  // The network goes away: no frames, no close. The link asks and hears nothing.
  await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
  expect(first.sent.filter((frame) => frame.type === 'session:ping').length).toBeGreaterThanOrEqual(2)
  expect(first.closed).toBeNull()
  await vi.advanceTimersByTimeAsync(HEARTBEAT_DEAD_MS)
  expect(first.closed).toEqual({ code: 1006 })
  // Reconnect, resume, reattach to the same server session: the message goes again.
  await vi.advanceTimersByTimeAsync(1000)
  const second = net.latest()
  expect(second).not.toBe(first)
  second.open()
  expect(second.last('session:resume')).toMatchObject({ conversationId: 'c' })
  second.frame({ type: 'session:created', sessionId: 's1' })
  expect(second.last('session:submitText')).toBeUndefined()
  second.frame({ type: 'session:submission', sessionId: 's1', id: '', known: [], receiptWindow: 'first' })
  expect(second.sent.filter((frame) => frame.type === 'session:submitText')).toEqual([
    expect.objectContaining({ submissionId: id, data: 'in flight' }),
  ])
  second.frame({ type: 'session:submission', id, text: 'in flight', state: 'read' })
  expect(rows.at(-1)).toMatchObject({ id, state: 'read' })
  chat.close()
})

it('the standard WebSocket adapter reports a terminated link at once, not after the closing handshake times out', () => {
  const ws = { readyState: 1, bufferedAmount: 0, send() {}, close: vi.fn(), onopen: null, onmessage: null, onclose: null, onerror: null }
  const closes: number[] = []
  const listener = { open() {}, message() {}, alive() {}, error() {}, close: (code: number) => closes.push(code) }
  const socket = webSocketPort(() => ws as WebSocketLike)('ws://h/ws/session', listener)
  socket.terminate!()
  expect(ws.close).toHaveBeenCalledTimes(1)
  expect(closes).toEqual([1006])
  // The handshake's late close is no longer heard.
  expect(ws.onclose).toBeNull()
})

it('a quiet link to a server without the probe is never dropped (nothing can prove it dead)', async () => {
  const { chat, net } = session()
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  await vi.advanceTimersByTimeAsync(5 * HEARTBEAT_DEAD_MS)
  expect(net.latest().closed).toBeNull()
  expect(net.latest().sent.filter((frame) => frame.type === 'session:ping')).toHaveLength(1)
  chat.close()
})

it('a busy stream is not probed; protocol pings serve a server that does not answer the probe', async () => {
  const { chat, net } = session({ ping: true })
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  for (let i = 0; i < 5; i++) {
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS / 4)
    net.latest().frame({ type: 'session:activity' })
  }
  expect(net.latest().pings).toBe(0)
  await vi.advanceTimersByTimeAsync(HEARTBEAT_QUIET_MS)
  expect(net.latest().pings).toBe(1)
  const socket = net.latest()
  socket.pong()
  await vi.advanceTimersByTimeAsync(HEARTBEAT_DEAD_MS + HEARTBEAT_INTERVAL_MS)
  expect(socket.closed).toEqual({ code: 1006 })
  expect(socket.pings).toBeGreaterThan(1)
  chat.close()
})
