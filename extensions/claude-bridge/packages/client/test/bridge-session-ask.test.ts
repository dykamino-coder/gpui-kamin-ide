// ask() through the public session: a message goes only for a live wait, and
// the answer belongs to the conversation that took the message.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BridgeSession, SessionError, type SessionErrorCode } from '../index.js'
import { fakeSockets } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function session() {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token: 'tok', cwd: '/work', socket: net.factory })
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  const server = (frame: Record<string, unknown>) => net.latest().frame(frame)
  const submitted = () => net.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.type === 'session:submitText')
  return { chat, net, server, submitted }
}

const code = (promise: Promise<unknown>): Promise<SessionErrorCode | 'resolved'> =>
  promise.then(
    () => 'resolved' as const,
    (error: unknown) => (error instanceof SessionError ? error.code : (String(error) as SessionErrorCode)),
  )

it('an ask() whose signal is already aborted sends nothing', async () => {
  const { chat, submitted } = session()
  const controller = new AbortController()
  controller.abort()
  expect(await code(chat.ask('never', { id: 'q1', signal: controller.signal }))).toBe('aborted')
  expect(submitted()).toEqual([])
  chat.close()
})

it('an ask() after close() fails with `closed` and sends nothing', async () => {
  const { chat, submitted } = session()
  const receipts: unknown[] = []
  chat.onReceipt((update) => receipts.push(update))
  chat.close()
  expect(await code(chat.ask('late', { id: 'q2' }))).toBe('closed')
  expect(submitted()).toEqual([])
  expect(receipts).toEqual([])
})
