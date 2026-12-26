// An engine that ends right after its start: the chat starts it again a few
// times and then waits for the user, whichever engine it is and whether or not
// the chat has a conversation yet.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BridgeSession, MAX_RESUME_FAILURES_BEFORE_FRESH as LIMIT, type SubmissionUpdate } from '../host.js'
import { REFUSED_START_MS } from '../session/identity.js'
import { fakeSockets } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const ENGINES = ['claude', 'codex', 'antigravity']
const HOUR = 3_600_000

/** A chat and the server's side of it. */
function chatWith(engine: string, conversationId?: string) {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'http://h', token: 't', cwd: '/w', engine, conversationId, socket: net.factory })
  const receipts: SubmissionUpdate[] = []
  chat.onReceipt((update) => receipts.push(update))
  let starts = 0
  const start = (created: Record<string, unknown> = {}) => {
    const socket = net.latest()
    if (socket.readyState === 0) socket.open()
    socket.frame({ type: 'session:created', sessionId: `s${++starts}`, engine, ...created })
    return { socket, sessionId: `s${starts}` }
  }
  /** Lets the pause pass until the chat dials again. */
  const next = (left: unknown) => {
    while (net.latest() === left) vi.advanceTimersToNextTimer()
  }
  chat.connect()
  return { chat, net, receipts, start, next }
}

/** Waits for the next attempt; false when the chat makes none within an hour. */
function redialed(net: ReturnType<typeof fakeSockets>): boolean {
  const before = net.sockets.length
  vi.advanceTimersByTime(HOUR)
  return net.sockets.length > before
}

it.each(ENGINES)('a new %s chat whose engine exits at once stops with the reason, and Retry starts it again', (engine) => {
  const t = chatWith(engine)
  for (let i = 1; i <= LIMIT; i++) {
    const { socket, sessionId } = t.start()
    vi.advanceTimersByTime(500)
    socket.frame({ type: 'session:exit', sessionId, code: 7 })
    if (i < LIMIT) t.next(socket)
  }
  expect(t.chat.state).toMatchObject({ status: 'error', refusal: 'parked', error: expect.stringContaining('exit code 7') })
  expect(redialed(t.net)).toBe(false)
  const left = t.net.latest()
  t.chat.conversation.retry()
  t.next(left)
  t.start()
  expect(t.chat.state.status).toBe('authenticated')
  t.chat.close()
})

it.each([undefined, 'A'])('an engine refused after its start stops too, however slow the refusal is (conversation %s)', (conversationId) => {
  const t = chatWith('antigravity', conversationId)
  const error = 'Bridge could not check the sign-in of Antigravity'
  for (let i = 1; i <= LIMIT; i++) {
    const { socket, sessionId } = t.start()
    vi.advanceTimersByTime(15_000) // longer than the pause needs to start over
    socket.frame({ type: 'session:error', sessionId, error })
    if (i < LIMIT) t.next(socket)
  }
  expect(t.chat.state).toMatchObject({ status: 'error', refusal: 'rejected', error })
  expect(redialed(t.net)).toBe(false)
  t.chat.close()
})

it('a refusal before any engine ran is tried again with a growing pause', () => {
  const t = chatWith('claude', 'A')
  const pauses: number[] = []
  for (let i = 0; i < 12; i++) {
    const { socket, sessionId } = t.start({ cliPending: true })
    vi.advanceTimersByTime(30_000)
    socket.frame({ type: 'session:error', sessionId, error: 'Resuming session took too long' })
    const from = Date.now()
    t.next(socket)
    pauses.push(Date.now() - from)
  }
  expect(pauses.at(-1)).toBeGreaterThanOrEqual(15_000)
  t.chat.close()
})

it.each([
  ['exits', { type: 'session:exit', code: 1 }, 8_000],
  ['is refused', { type: 'session:error', error: 'gone' }, REFUSED_START_MS],
])('an engine that worked and then %s is always started again', (_what, end, worked) => {
  const t = chatWith('codex')
  for (let i = 0; i < LIMIT * 2; i++) {
    const { socket, sessionId } = t.start()
    vi.advanceTimersByTime(worked)
    socket.frame({ ...end, sessionId })
    t.next(socket)
  }
  expect(t.chat.state.status).toBe('connecting')
  t.chat.close()
})

it('a start that worked clears the failed ones before it', () => {
  const t = chatWith('claude')
  const run = (alive: number) => {
    const { socket, sessionId } = t.start()
    vi.advanceTimersByTime(alive)
    socket.frame({ type: 'session:exit', sessionId, code: 1 })
    return socket
  }
  for (const alive of [500, 500, 60_000, 500, 500]) t.next(run(alive))
  run(500)
  expect(t.chat.state.status).toBe('error')
  t.chat.close()
})

it('a message written between the starts goes out once, after Retry', () => {
  const t = chatWith('claude', 'A')
  const sent = () => t.net.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.type === 'session:submitText')
  for (let i = 1; i <= LIMIT; i++) {
    const { socket, sessionId } = t.start({ cliPending: true })
    socket.frame({ type: 'session:conversation-id', sessionId, conversationId: 'A', revision: 1 })
    socket.frame({ type: 'session:started', sessionId, engine: 'claude' })
    vi.advanceTimersByTime(500)
    socket.frame({ type: 'session:exit', sessionId, code: 1 })
    if (i === 1) t.chat.submit('hello')
    if (i < LIMIT) t.next(socket)
  }
  const left = t.net.latest()
  t.chat.conversation.retry()
  t.next(left)
  t.start()
  vi.advanceTimersByTime(60_000)
  expect(sent()).toHaveLength(1)
  t.chat.close()
})

it('a message sent to an engine that dies is not sent twice and stays with the user', () => {
  const t = chatWith('claude')
  const sent = () => t.net.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.type === 'session:submitText')
  const first = t.start()
  t.chat.submit('hello')
  expect(sent()).toHaveLength(1)
  for (let run = first, i = 1; i <= LIMIT; i++) {
    vi.advanceTimersByTime(500)
    run.socket.frame({ type: 'session:exit', sessionId: run.sessionId, code: 1 })
    if (i === LIMIT) break
    t.next(run.socket)
    run = t.start()
  }
  expect(t.chat.state.status).toBe('error')
  expect(sent()).toHaveLength(1)
  expect(t.receipts.at(-1)).toMatchObject({ text: 'hello', state: 'uncertain', retryable: true })
  // After Retry it still waits for the user's word, and then goes once.
  const left = t.net.latest()
  t.chat.conversation.retry()
  t.next(left)
  t.start()
  expect(sent()).toHaveLength(1)
  t.chat.action(t.receipts.at(-1)!.id!, 'push')
  expect(sent()).toHaveLength(2)
  t.chat.close()
})
