// The public session API end to end against a scripted server: connect, start,
// send, receipt, reconnect with resume, held messages, close.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BridgeSession, CLOSED_WARNING, MAX_RESUME_FAILURES_BEFORE_FRESH, RECONNECTING_REFUSAL, RECONNECT_FIRST_MS, type SubmissionUpdate } from '../host.js'
import { fakeSockets } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function session(extra: Partial<ConstructorParameters<typeof BridgeSession>[0]> = {}) {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token: 'tok', cwd: '/work', socket: net.factory, ...extra })
  const receipts: SubmissionUpdate[] = []
  chat.onReceipt((update) => receipts.push(update))
  return { chat, net, receipts }
}

it.each(['claude', 'codex', 'antigravity'])('keeps the switched chat on %s across a reconnect', async (engine) => {
  const old = engine === 'claude' ? 'codex' : 'claude'
  const { chat, net } = session({ engine: old, model: 'previous', start: () => ({ engine: old, model: 'previous' }) })
  chat.connect()
  const socket = net.latest()
  socket.open()
  socket.frame({ type: 'session:restarted', sessionId: 'early', engine })
  expect(chat.sessionId).toBeUndefined()
  socket.frame({ type: 'session:created', sessionId: 's1' })
  socket.frame({ type: 'session:conversation-id', sessionId: 's1', conversationId: 'chat', revision: 3 })
  socket.frame({ type: 'session:restarted', sessionId: '' })
  expect(chat.sessionId).toBe('s1')
  chat.send({ type: 'session:switch-engine', engine, model: 'next' })
  socket.frame({ type: 'jsonl:status', status: 'watching', sessionId: 's2', conversationId: 'chat', revision: 1, segmentIndex: { segments: [] } })
  socket.frame({ type: 'session:restarted', sessionId: 's2', engine, model: 'next' })
  expect(chat.sessionId).toBe('s2')
  socket.frame({ type: 'session:conversation-id', sessionId: 's2', conversationId: 'chat', revision: 1 })
  expect(chat.history.segmentIndex).toEqual({ segments: [] })
  socket.frame({ type: 'session:activity', sessionId: 's2', isWorking: true })
  socket.frame({ type: 'session:activity', sessionId: 's1', isWorking: false })
  socket.frame({ type: 'session:exit', sessionId: 's1' })
  expect(chat.working).toBe(true)
  expect(chat.sessionId).toBe('s2')
  socket.drop()
  await vi.advanceTimersByTimeAsync(1000)
  net.latest().open()
  expect(net.latest().sent[0]).toMatchObject({ type: 'session:resume', conversationId: 'chat', engine })
  expect(net.latest().sent[0]).not.toHaveProperty('model')
  chat.close()
})

it('can disconnect on the switch receipt itself and resume the joining journal before any later frame', async () => {
  const { chat, net } = session({ engine: 'claude', conversationId: 'source' })
  chat.connect()
  const socket = net.latest()
  socket.open()
  socket.frame({ type: 'session:created', sessionId: 's1' })
  const seen: Array<string | null> = []
  chat.onState((state) => {
    if (state.sessionId === 's2') seen.push(chat.conversationId)
  })
  socket.frame({ type: 'session:restarted', sessionId: 's2', engine: 'codex', conversationId: 'target', revision: 1 })
  socket.drop()
  await vi.advanceTimersByTimeAsync(1000)
  net.latest().open()
  expect(net.latest().sent[0]).toMatchObject({ type: 'session:resume', conversationId: 'target', engine: 'codex' })
  expect(seen).toEqual(['target'])
  chat.close()
})

it('reconnects a restarted, still unnamed chat with the last confirmed model and session', async () => {
  const { chat, net } = session({ engine: 'claude', model: 'previous' })
  chat.connect()
  const socket = net.latest()
  socket.open()
  socket.frame({ type: 'session:created', sessionId: 's1' })
  socket.frame({ type: 'session:restarted', sessionId: 's2', engine: 'codex', model: 'next' })
  socket.frame({ type: 'session:model-changed', sessionId: 's2', model: 'current', inPlace: true })
  socket.frame({ type: 'session:model-changed', sessionId: 's1', model: 'late' })
  chat.send({ type: 'session:switch-engine', engine: 'antigravity' })
  socket.frame({ type: 'session:engine-switch-failed', error: 'unavailable' })
  socket.drop()
  await vi.advanceTimersByTimeAsync(1000)
  net.latest().open()
  expect(net.latest().sent[0]).toMatchObject({ type: 'session:create', previousSessionId: 's2', engine: 'codex', model: 'current' })
  chat.close()
})

it('names its previous session when a chat without a conversation reconnects', async () => {
  const { chat, net } = session({ engine: 'antigravity' })
  chat.connect()
  net.latest().open()
  expect(net.latest().sent[0]).toMatchObject({ type: 'session:create' })
  expect(net.latest().sent[0]).not.toHaveProperty('previousSessionId')
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  net.latest().drop()
  await vi.advanceTimersByTimeAsync(1000)
  net.latest().open()
  expect(net.latest().sent[0]).toMatchObject({ type: 'session:create', previousSessionId: 's1', engine: 'antigravity' })
  chat.close()
})

it('runs one chat: start, send, final receipt, reconnect and resume, close', async () => {
  const { chat, net, receipts } = session({ engine: 'codex', model: 'gpt-5' })
  chat.connect()
  expect(net.latest().url).toBe('wss://bridge.example/ws/session')
  expect(chat.state.status).toBe('connecting')
  const ready = chat.ready()
  net.latest().open()
  expect(net.latest().sent[0]).toMatchObject({
    type: 'session:create',
    token: 'tok',
    cwd: '/work',
    engine: 'codex',
    model: 'gpt-5',
    protocolVersion: 1,
    history: { mode: 'paged' },
  })
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  await expect(ready).resolves.toEqual({ sessionId: 's1' })
  expect(chat.sessionId).toBe('s1')

  const id = chat.submit('hello')!
  expect(net.latest().last('session:submitText')).toEqual({ type: 'session:submitText', data: 'hello', submissionId: id })
  const settled = chat.settled(id)
  net.latest().frame({ type: 'session:submission', id, text: 'hello', state: 'queued' })
  net.latest().frame({ type: 'session:conversation-id', sessionId: 's1', conversationId: 'c1', revision: 1 })
  expect(net.latest().last('session:conversation-id-ack')).toEqual({
    type: 'session:conversation-id-ack',
    sessionId: 's1',
    conversationId: 'c1',
    revision: 1,
  })
  net.latest().frame({ type: 'session:submission', id, text: 'hello', state: 'read' })
  await expect(settled).resolves.toMatchObject({ id, state: 'read' })
  expect(receipts.map((row) => row.state)).toEqual(['queued', 'read'])
  expect(chat.conversationId).toBe('c1')

  // A network fault: the next socket resumes the same conversation after the backoff.
  net.latest().drop()
  expect(chat.state).toMatchObject({ status: 'connecting', retryAttempt: 1 })
  expect(net.sockets).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1000)
  expect(net.sockets).toHaveLength(2)
  net.latest().open()
  expect(net.latest().sent[0]).toMatchObject({
    type: 'session:resume',
    conversationId: 'c1',
    noSpawnOnNotFound: true,
    engine: 'codex',
  })
  expect(net.latest().sent[0]).not.toHaveProperty('model')
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  await expect(chat.ready()).resolves.toEqual({ sessionId: 's1' })

  chat.close()
  expect(net.latest().last('session:end')).toEqual({ type: 'session:end' })
  expect(net.latest().closed).not.toBeNull()
  expect(chat.state.status).toBe('disconnected')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(net.sockets).toHaveLength(2)
})

it('holds a message while its conversation reconnects and sends it once the session is back', async () => {
  const { chat, net, receipts } = session({ conversationId: 'c1' })
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  net.latest().drop()
  const id = chat.submit('while away')!
  expect(id).not.toBeNull()
  expect(receipts.at(-1)).toMatchObject({ id, state: 'queued' })
  await vi.advanceTimersByTimeAsync(1000)
  net.latest().open()
  expect(net.latest().sent.map((frame) => frame.type)).toEqual(['session:resume', 'session:ping'])
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  expect(net.latest().last('session:submitText')).toEqual({ type: 'session:submitText', data: 'while away', submissionId: id })
  chat.close({ endSession: false })
  expect(net.latest().last('session:end')).toBeUndefined()
})

it('returns a message at once when there is no conversation to wait for, and held ones on close', async () => {
  const { chat, net, receipts } = session()
  expect(chat.submit('too early')).toBeNull()
  expect(receipts.at(-1)).toMatchObject({ state: 'cancelled', rejected: true, warning: RECONNECTING_REFUSAL })

  const held = session({ conversationId: 'c1' })
  held.chat.connect()
  const id = held.chat.submit('waiting')!
  held.chat.close()
  expect(held.receipts.at(-1)).toMatchObject({ id, state: 'cancelled', rejected: true, warning: CLOSED_WARNING })
  expect(held.chat.submit('after close')).toBeNull()
  expect(net.sockets).toHaveLength(0)
})

it('retries fast once, backs off 1 s, 2 s while the server stays away, and resets after a stable session', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0) // no jitter: the whole step
  const { chat, net } = session()
  chat.connect()
  for (const delay of [RECONNECT_FIRST_MS, 1000, 2000]) {
    net.latest().drop()
    expect(chat.state.nextRetryAt).toBe(Date.now() + delay)
    await vi.advanceTimersByTimeAsync(delay - 1)
    const count = net.sockets.length
    await vi.advanceTimersByTimeAsync(1)
    expect(net.sockets).toHaveLength(count + 1)
  }
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  await vi.advanceTimersByTimeAsync(10_000)
  net.latest().drop()
  expect(chat.state).toMatchObject({ retryAttempt: 1 })
  chat.close()
})

it('a refusal that would repeat is held instead of retried', async () => {
  const { chat, net } = session({ conversationId: 'gone' })
  chat.connect()
  const ready = chat.ready()
  net.latest().open()
  net.latest().frame({ type: 'session:resume-not-found' })
  await expect(ready).rejects.toThrow('not found')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(net.sockets).toHaveLength(1)

  const taken = session()
  taken.chat.connect()
  taken.net.latest().open()
  taken.net.latest().frame({ type: 'session:created', sessionId: 's1' })
  taken.net.latest().drop(4003, 'taken')
  expect(taken.chat.state.status).toBe('error')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(taken.net.sockets).toHaveLength(1)
  chat.close()
  taken.chat.close()
})

it('answers a client tool call, or denies it without a handler', async () => {
  const answered = session({ toolCall: async (call) => ({ echoed: call.toolName, input: call.input }) })
  answered.chat.connect()
  answered.net.latest().open()
  answered.net.latest().frame({ type: 'session:created', sessionId: 's', mcpTaskOwner: 'o' })
  answered.net.latest().frame({ type: 'mcp:call', requestId: 'r1', toolName: 'read', taskOwner: 'o', sessionId: 's' })
  await vi.advanceTimersByTimeAsync(0)
  expect(answered.net.latest().last('mcp:response')).toEqual({
    type: 'mcp:response',
    requestId: 'r1',
    taskOwner: 'o',
    sessionId: 's',
    result: { echoed: 'read', input: {} }, // the server sent no arguments: an empty input
  })
  const denied = session()
  denied.chat.connect()
  denied.net.latest().open()
  denied.net.latest().frame({ type: 'session:created', sessionId: 's2' })
  denied.net.latest().frame({ type: 'mcp:call', requestId: 'r2', toolName: 'read' })
  await vi.advanceTimersByTimeAsync(0)
  expect(denied.net.latest().last('mcp:denied')).toMatchObject({ requestId: 'r2', reason: 'This client executes no tools' })
  answered.chat.close()
  denied.chat.close()
})

it('a session the server never confirms is torn down and retried', async () => {
  const { chat, net } = session()
  chat.connect()
  net.latest().open()
  await vi.advanceTimersByTimeAsync(25_000)
  expect(net.sockets[0]!.closed).toEqual({ code: 1006 })
  await vi.advanceTimersByTimeAsync(1000)
  expect(net.sockets).toHaveLength(2)
  chat.close()
})

it('takes a message the ending session returns, also when that exit is the one that parks the chat', () => {
  const { chat, net, receipts } = session({ conversationId: 'A' })
  chat.connect()
  net.latest().open()
  for (let i = 0; i < MAX_RESUME_FAILURES_BEFORE_FRESH; i++) {
    net.latest().frame({ type: 'session:created', sessionId: `s${i}` })
    // The server's order: what the engine did not take, then the exit.
    net.latest().frame({ type: 'session:submission', sessionId: `s${i}`, id: `m${i}`, text: 'unsent', state: 'cancelled', rejected: true })
    net.latest().frame({ type: 'session:exit', sessionId: `s${i}`, code: 1 })
  }
  expect(chat.state.status).toBe('error')
  expect(receipts.map((row) => [row.id, row.state, row.rejected, row.text])).toEqual(
    Array.from({ length: MAX_RESUME_FAILURES_BEFORE_FRESH }, (_, i) => [`m${i}`, 'cancelled', true, 'unsent']),
  )
  chat.close()
})
