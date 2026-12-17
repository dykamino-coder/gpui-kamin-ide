// What a public BridgeSession takes from the server, in the order a KaminIDE
// tab takes it: frames of another conversation, of an identity not announced
// yet or of another session never reach the session's state or its listeners.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BridgeSession } from '../index.js'
import type { HistoryStatus } from '../index.js'
import { fakeSockets } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function session(conversationId?: string) {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token: 'tok', cwd: '/work', socket: net.factory, ...(conversationId ? { conversationId } : {}) })
  const heard: Array<Record<string, unknown>> = []
  const statuses: HistoryStatus[] = []
  chat.onMessage((frame) => heard.push(frame))
  chat.history.onStatus((status) => statuses.push(status))
  chat.connect()
  net.latest().open()
  return { chat, net, heard, statuses, types: () => heard.map((frame) => frame.type) }
}

const stamp = (conversationId: string, revision: number) => ({ sessionId: 's1', conversationId, revision })
const index = { segments: [{ fromTs: 'a', toTs: 'b' }] }

it('drops the history of the conversation it left, even when it arrives after the change', () => {
  const { chat, net, heard, statuses } = session()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  net.latest().frame({ type: 'session:conversation-id', ...stamp('c1', 1) })
  net.latest().frame({ type: 'session:conversation-id', ...stamp('c2', 2) })
  const before = statuses.length
  net.latest().frame({ type: 'jsonl:status', status: 'watching', segmentIndex: index, ...stamp('c1', 1) })
  net.latest().frame({ type: 'jsonl:entries', entries: [{ uuid: 'old' }], ...stamp('c1', 1) })
  expect(chat.history.segmentIndex).toBeNull()
  expect(statuses).toHaveLength(before)
  expect(heard.filter((frame) => String(frame.type).startsWith('jsonl:'))).toEqual([])
  // The current conversation's history passes.
  net.latest().frame({ type: 'jsonl:status', status: 'watching', segmentIndex: index, ...stamp('c2', 2) })
  expect(chat.history.segmentIndex).toEqual(index)
  chat.close()
})

it('holds history of a revision not announced yet and delivers it after the announcement', () => {
  const { chat, net, types } = session()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  net.latest().frame({ type: 'session:conversation-id', ...stamp('c1', 1) })
  net.latest().frame({ type: 'jsonl:entries', entries: [{ uuid: 'next' }], ...stamp('c2', 2) })
  expect(types()).not.toContain('jsonl:entries')
  net.latest().frame({ type: 'session:conversation-id', ...stamp('c2', 2) })
  expect(types().slice(-2)).toEqual(['session:conversation-id', 'jsonl:entries'])
  chat.close()
})

it('keeps the frames the session machine consumed from its listeners', () => {
  const { chat, net, heard } = session('c1')
  // An old server spawned a temporary chat for a resume it could not find.
  net.latest().frame({ type: 'session:created', sessionId: 'temporary', resumeNotFound: true })
  expect(heard).toEqual([])
  expect(net.latest().last('session:end')).toEqual({ type: 'session:end' })
  expect(chat.state).toMatchObject({ refusal: 'not-found' })
  chat.close()
})

it('refuses history requests while the conversation identity is on hold', () => {
  const { chat, net } = session('c1')
  net.latest().frame({ type: 'session:resume-not-found' })
  expect(chat.history.older(10)).toBe(false)
  expect(chat.history.segment('a', 'b')).toBe(false)
  expect(net.latest().sent.filter((frame) => String(frame.type).startsWith('jsonl:'))).toEqual([])
  chat.close()
})

it('takes live stream frames only for the session it confirmed', () => {
  const { chat, net, types } = session()
  net.latest().frame({ type: 'streaming:delta', sessionId: 's1', delta: 'early' })
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  net.latest().frame({ type: 'streaming:delta', sessionId: 's0', delta: 'replaced session' })
  net.latest().frame({ type: 'streaming:delta', delta: 'unbound' })
  expect(types()).toEqual(['session:created'])
  net.latest().frame({ type: 'streaming:delta', sessionId: 's1', delta: 'mine' })
  expect(types()).toEqual(['session:created', 'streaming:delta'])
  chat.close()
})

it('does not confirm a session from a frame without a session id', async () => {
  const { chat, net, heard } = session()
  const ready = chat.ready({ timeoutMs: 1000 })
  net.latest().frame({ type: 'session:created' })
  net.latest().frame({ type: 'session:created', sessionId: 42 })
  expect(chat.state.status).toBe('connected')
  expect(heard).toEqual([])
  const settled = expect(ready).rejects.toThrow('No session within 1000 ms')
  await vi.advanceTimersByTimeAsync(1000)
  await settled
  chat.close()
})

it('takes queue-wide receipt rows (an empty id) and drops a receipt without one', () => {
  const { chat, net, types } = session()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  net.latest().frame({ type: 'session:submission', sessionId: 's1', id: '', capable: false, warning: 'receipts off' })
  net.latest().frame({ type: 'session:submission', sessionId: 's1', state: 'read' })
  expect(types()).toEqual(['session:created', 'session:submission'])
  chat.close()
})

it('sends its protocol fields over whatever the start option returns', () => {
  const net = fakeSockets()
  const chat = new BridgeSession({
    serverUrl: 'https://bridge.example', token: 'tok', cwd: '/work', conversationId: 'c1', socket: net.factory,
    start: () => ({ type: 'session:create', token: 'other', conversationId: 'c9', noSpawnOnNotFound: false, basePrompt: 'kept' }),
  })
  chat.connect()
  net.latest().open()
  expect(net.latest().sent[0]).toMatchObject({ type: 'session:resume', token: 'tok', conversationId: 'c1', noSpawnOnNotFound: true, basePrompt: 'kept' })
  chat.close()
})
