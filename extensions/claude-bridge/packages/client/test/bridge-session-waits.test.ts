// Every wait of the public session ends one predictable way: with its value or
// a SessionError whose code says why (timeout, aborted, refused, changed,
// unsent, closed). close() ends all of them and leaves no timer behind, and a
// history page comes back as the answer to its own request.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BridgeSession, HISTORY_REQUEST_MS, INVALID_TOKEN_NOTICE, SessionError, type SessionErrorCode } from '../index.js'
import { RECONNECT_FIRST_MS } from '../host.js'
import { fakeSockets } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function session(confirm = true) {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token: 'tok', cwd: '/work', socket: net.factory })
  chat.connect()
  net.latest().open()
  if (confirm) net.latest().frame({ type: 'session:created', sessionId: 's1' })
  return { chat, net, server: (frame: Record<string, unknown>) => net.latest().frame(frame) }
}

const code = (promise: Promise<unknown>): Promise<SessionErrorCode | 'resolved'> =>
  promise.then(
    () => 'resolved' as const,
    (error: unknown) => (error instanceof SessionError ? error.code : (String(error) as SessionErrorCode)),
  )

it('close() ends every open wait with `closed` and leaves no timer', async () => {
  const { chat, net } = session(false)
  const waits = [
    chat.ready(),
    chat.settled('m1'),
    chat.ask('question'),
    chat.history.olderPage(100),
  ].map(code)
  const timers = vi.getTimerCount()
  expect(timers).toBeGreaterThan(0)
  chat.close()
  // The held message of ask() comes back as its cancelled row: `returned`.
  expect(await Promise.all(waits)).toEqual(['closed', 'closed', 'returned', 'closed'])
  expect(vi.getTimerCount()).toBe(0)
  expect(net.latest().closed).not.toBeNull()
  // A wait after close fails at once.
  expect(await code(chat.ready())).toBe('closed')
})

it('a refusal during reconnect can still withdraw the next unsent question', async () => {
  const { chat, net, server } = session()
  server({ type: 'session:conversation-id', sessionId: 's1', conversationId: 'c1', revision: 1 })
  net.latest().drop()
  const controller = new AbortController()
  chat.onReceipt(row => { if (row.id === 'first' && row.rejected) controller.abort() })
  chat.submit('first', { id: 'first' })
  const answer = code(chat.ask('dependent', { signal: controller.signal }))
  chat.connect()
  const socket = net.latest()
  socket.open()
  vi.spyOn(socket, 'send').mockImplementationOnce(() => { throw new Error('first refused') })
  server({ type: 'session:created', sessionId: 's1' })
  expect(controller.signal.aborted).toBe(true)
  expect(await answer).toBe('aborted')
  expect(socket.last('session:submitText')).toBeUndefined()
  chat.close()
})

it('aborting after transmission leaves the unconfirmed message alone', async () => {
  const { chat, net, server } = session()
  const controller = new AbortController()
  const answer = code(chat.ask('sent', { id: 'one', signal: controller.signal }))
  controller.abort()
  expect(await answer).toBe('aborted')
  expect(net.latest().sent.filter(frame => frame.type === 'session:submitText')).toHaveLength(1)
  expect(net.latest().last('session:submission-action')).toBeUndefined()
  server({ type: 'session:submission', id: 'one', state: 'read' })
  expect(await chat.settled('one')).toMatchObject({ state: 'read' })
  chat.close()
})

it('a wait ends with `timeout` or `aborted`, and only once', async () => {
  const { chat } = session(false)
  const timedOut = code(chat.ready({ timeoutMs: 50 }))
  const controller = new AbortController()
  const aborted = code(chat.settled('m1', { signal: controller.signal }))
  controller.abort()
  await vi.advanceTimersByTimeAsync(50)
  expect(await timedOut).toBe('timeout')
  expect(await aborted).toBe('aborted')
  const before = new AbortController()
  before.abort()
  expect(await code(chat.ready({ signal: before.signal }))).toBe('aborted')
  chat.close()
})

it('ready() fails with `refused` and names the refusal when a retry would repeat it', async () => {
  const { chat, net } = session(false)
  const ready = chat.ready().catch((caught: unknown) => caught)
  net.latest().drop(4001, 'Invalid token')
  await vi.advanceTimersByTimeAsync(0)
  const error = await ready
  expect(error).toBeInstanceOf(SessionError)
  expect(error).toMatchObject({ code: 'refused', refusal: 'invalid-token', message: INVALID_TOKEN_NOTICE })
  chat.close()
})

it('ready() fails with `refused`/`configuration` when the server rejects the configuration, and retry() starts again', async () => {
  const { chat, net, server } = session(false)
  const ready = chat.ready().catch((caught: unknown) => caught)
  // The server keeps the socket for a repaired start (session-error.ts sendConfigurationError).
  server({ type: 'session:error', error: 'Invalid hooks configuration', fatal: false, configurationRejected: true })
  await vi.advanceTimersByTimeAsync(0)
  expect(await ready).toMatchObject({ code: 'refused', refusal: 'configuration', message: 'Invalid hooks configuration' })
  expect(chat.state).toMatchObject({ status: 'error', refusal: 'configuration' })
  // Nothing retries by itself: the same configuration would be refused again.
  await vi.advanceTimersByTimeAsync(120_000)
  expect(net.sockets).toHaveLength(1)
  chat.conversation.retry()
  await vi.advanceTimersByTimeAsync(RECONNECT_FIRST_MS * 2)
  expect(net.sockets).toHaveLength(2)
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's2' })
  expect(await chat.ready()).toEqual({ sessionId: 's2' })
  chat.close()
})
it('a history page request resolves with its own answer, and an identical one shares it', async () => {
  const { chat, net, server } = session()
  const first = chat.history.olderPage(500)
  const same = chat.history.olderPage(500)
  const segment = chat.history.segmentPage('a', 'b')
  expect(net.latest().sent.filter((frame) => frame.type === 'jsonl:segment-request')).toHaveLength(2)
  server({ type: 'jsonl:segment-response', fromTs: 'a', toTs: 'b', records: [{ type: 'user', uuid: 'u1' }], nextPos: 0 })
  server({ type: 'jsonl:segment-response', fromTs: '', toTs: '', beforePos: 500, records: [{ type: 'assistant' }], nextPos: 10 })
  expect(await first).toMatchObject({ beforePos: 500, nextPos: 10, records: [{ type: 'assistant' }] })
  expect(await same).toBe(await first)
  expect((await segment).records).toEqual([{ type: 'user', uuid: 'u1' }])
  chat.close()
})

it('identical page requests share one request but each keeps its own signal and deadline', async () => {
  const { chat, net, server } = session()
  const controller = new AbortController()
  const kept = chat.history.olderPage(500)
  const cancelled = code(chat.history.olderPage(500, { signal: controller.signal }))
  const short = code(chat.history.olderPage(500, { timeoutMs: 10 }))
  expect(net.latest().sent.filter((frame) => frame.type === 'jsonl:segment-request')).toHaveLength(1)
  controller.abort()
  await vi.advanceTimersByTimeAsync(10)
  expect(await cancelled).toBe('aborted')
  expect(await short).toBe('timeout')
  server({ type: 'jsonl:segment-response', fromTs: '', toTs: '', beforePos: 500, records: [], nextPos: 0 })
  await expect(kept).resolves.toMatchObject({ beforePos: 500 })
  // Every wait ended: the next identical request is sent again.
  void chat.history.olderPage(500).catch(() => {})
  expect(net.latest().sent.filter((frame) => frame.type === 'jsonl:segment-request')).toHaveLength(2)
  chat.close()
})

it('a malformed page answer fails its request with `invalid`; an empty page is a page', async () => {
  const { chat, server } = session()
  const pages: unknown[] = []
  chat.history.onPage((answer) => pages.push(answer))
  const bad = code(chat.history.olderPage(5))
  server({ type: 'jsonl:segment-response', fromTs: '', toTs: '', beforePos: 5, records: 'bad', nextPos: 0 })
  expect(await bad).toBe('invalid')
  const badRecord = code(chat.history.segmentPage('a', 'b'))
  server({ type: 'jsonl:segment-response', fromTs: 'a', toTs: 'b', records: [{ type: 'user' }, 'not a record'] })
  expect(await badRecord).toBe('invalid')
  const badPos = code(chat.history.olderPage(6))
  server({ type: 'jsonl:segment-response', fromTs: '', toTs: '', beforePos: 6, records: [], nextPos: 'x' })
  expect(await badPos).toBe('invalid')
  expect(pages).toEqual([])
  // Blocks of a kind the model does not name yet are kept.
  const empty = chat.history.olderPage(7)
  server({ type: 'jsonl:segment-response', fromTs: '', toTs: '', beforePos: 7, records: [], nextPos: 0 })
  await expect(empty).resolves.toMatchObject({ beforePos: 7, records: [] })
  const unknown = chat.history.segmentPage('c', 'd')
  const record = { type: 'assistant', uuid: 'u', message: { content: [{ type: 'future_block', data: 1 }] } }
  server({ type: 'jsonl:segment-response', fromTs: 'c', toTs: 'd', records: [record] })
  expect((await unknown).records).toEqual([record])
  chat.close()
})

it('a history page request fails with `unsent`, `changed` or `timeout`', async () => {
  const offline = new BridgeSession({ serverUrl: 'https://bridge.example', token: 'tok', cwd: '/work', socket: fakeSockets().factory })
  expect(await code(offline.history.olderPage(1))).toBe('unsent')
  const { chat, server } = session()
  server({ type: 'session:conversation-id', conversationId: 'c1', revision: 1, sessionId: 's1' })
  const changed = code(chat.history.olderPage(2))
  chat.conversation.startNew()
  server({ type: 'session:created', sessionId: 's2' }) // the new conversation is confirmed
  expect(await changed).toBe('changed')
  const late = code(chat.history.segmentPage('', ''))
  await vi.advanceTimersByTimeAsync(HISTORY_REQUEST_MS)
  expect(await late).toBe('timeout')
  chat.close()
})

it('an error state names no session', () => {
  const { chat, server } = session()
  expect(chat.state).toEqual({ status: 'authenticated', sessionId: 's1' })
  const states: Array<typeof chat.state> = []
  chat.onState((state) => states.push(state))
  server({ type: 'session:error', error: 'Engine crashed' })
  const failed = states.find((state) => state.status === 'error')
  expect(failed).toMatchObject({ status: 'error', error: 'Engine crashed' })
  expect(failed).not.toHaveProperty('sessionId')
  chat.close()
})
