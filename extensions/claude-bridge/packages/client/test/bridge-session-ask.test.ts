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

const assistant = (id: string, text: string) => ({ type: 'assistant', uuid: `u-${id}`, message: { id, role: 'assistant', content: [{ type: 'text', text }] } })
const activity = (sessionId: string, isWorking: boolean) => ({ type: 'session:activity', sessionId, isWorking })
const conversationId = (sessionId: string, id: string, revision = 1) => ({ type: 'session:conversation-id', sessionId, conversationId: id, revision })

it.each(['aborted', 'timeout', 'escape'])('a held ask never goes out after %s', async reason => {
  const { chat, server, net, submitted } = session()
  server(conversationId('s1', 'c1'))
  net.latest().drop()
  const controller = new AbortController()
  const answer = code(chat.ask('withdraw', { id: 'q', signal: controller.signal, timeoutMs: 10 }))
  chat.submit('keep', { id: 'other' })
  const later = reason === 'escape' ? code(chat.ask('also withdraw')) : undefined
  if (reason === 'aborted') controller.abort()
  if (reason === 'timeout') vi.advanceTimersByTime(10)
  if (reason === 'escape') chat.escape()
  // No promise tick between giving up and the socket returning.
  chat.connect()
  net.latest().open()
  server({ type: 'session:created', sessionId: 's1' })
  server(conversationId('s1', 'c1', 2))
  await vi.advanceTimersByTimeAsync(0)
  expect(submitted().map(frame => frame.data)).toEqual(later ? [] : ['keep'])
  expect(await answer).toBe(later ? 'returned' : reason)
  if (later) expect(await later).toBe('returned')
  expect(await chat.settled('q')).toMatchObject({ state: 'cancelled' })
  chat.close()
})

it('aborting a queued ask ends it immediately without letting the third overtake the first', async () => {
  const { chat, server, submitted } = session()
  const first = chat.ask('first', { id: 'one' })
  const controller = new AbortController()
  const second = code(chat.ask('second', { signal: controller.signal }))
  const third = code(chat.ask('third', { timeoutMs: 10 }))
  controller.abort()
  await vi.advanceTimersByTimeAsync(50)
  expect(await Promise.race([second, 'still waiting'])).toBe('aborted')
  expect(submitted().map(frame => frame.data)).toEqual(['first'])
  server({ type: 'session:submission', id: 'one', state: 'read', localResponse: 'ok' })
  await first
  await vi.advanceTimersByTimeAsync(0)
  expect(submitted().map(frame => frame.data)).toEqual(['first', 'third'])
  chat.close()
  expect(await third).toBe('closed')
})

it('an ask() of a conversation the session left fails with `changed`, never with the next one\'s reply', async () => {
  const { chat, server } = session()
  server(conversationId('s1', 'c1'))
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  const answer = code(chat.ask('question', { id: 'q1' }))
  server({ type: 'session:submission', id: 'q1', state: 'read', text: 'question' })
  server(activity('s1', true))
  chat.conversation.startNew()
  server({ type: 'session:created', sessionId: 's2' })
  server(conversationId('s2', 'c2'))
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  server(activity('s2', true))
  server({ type: 'jsonl:entries', entries: [assistant('b1', 'an answer in c2')] })
  server(activity('s2', false))
  expect(await answer).toBe('changed')
  chat.close()
})

it('an ask() survives the first naming of a new conversation and a reconnect to the same one', async () => {
  const { chat, net, server } = session()
  const answer = chat.ask('question', { id: 'q1' })
  server({ type: 'session:submission', id: 'q1', state: 'read', text: 'question' })
  server(activity('s1', true))
  server(conversationId('s1', 'c1')) // the first id of a new conversation
  net.latest().drop()
  await vi.advanceTimersByTimeAsync(1000)
  net.latest().open()
  expect(net.latest().sent[0]).toMatchObject({ type: 'session:resume', conversationId: 'c1' })
  server({ type: 'session:created', sessionId: 's1' })
  server(conversationId('s1', 'c1', 2))
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  server({ type: 'jsonl:entries', entries: [assistant('a1', 'the answer')] })
  server(activity('s1', false))
  await expect(answer).resolves.toMatchObject({ text: 'the answer', conversationId: 'c1' })
  chat.close()
})

it('does not take replayed answers for a new question in an existing conversation', async () => {
  const { chat, server } = session()
  server(conversationId('s1', 'existing'))
  const answer = chat.ask('question', { id: 'q1' })
  server({ type: 'session:submission', id: 'q1', state: 'read' })
  server(activity('s1', true))
  server(activity('s1', false))
  server({ type: 'jsonl:status', status: 'watching' })
  server({ type: 'jsonl:entries', entries: [assistant('past', 'previous answer')] })
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  server({ type: 'jsonl:entries', entries: [assistant('now', 'new answer')] })
  await expect(answer).resolves.toMatchObject({ text: 'new answer' })
  chat.close()
})

it('a local answer names the conversation the session is bound to', async () => {
  const { chat, server } = session()
  server(conversationId('s1', 'c1'))
  const answer = chat.ask('/cost', { id: 'q1' })
  server({ type: 'session:submission', id: 'q1', state: 'read', text: '/cost', localResponse: 'Total cost: $0' })
  await expect(answer).resolves.toMatchObject({ text: 'Total cost: $0', conversationId: 'c1', final: true })
  chat.close()
})

it('conversation.identified() waits, bounded, for the conversation the server names', async () => {
  const { chat, server } = session()
  const named = chat.conversation.identified()
  const bounded = code(chat.conversation.identified({ timeoutMs: 10 }))
  await vi.advanceTimersByTimeAsync(10)
  expect(await bounded).toBe('timeout')
  server(conversationId('s1', 'c1'))
  await expect(named).resolves.toBe('c1')
  await expect(chat.conversation.identified()).resolves.toBe('c1') // at once
  // A new conversation chosen: the old id is not its name.
  chat.conversation.startNew()
  const next = chat.conversation.identified()
  server({ type: 'session:created', sessionId: 's2' })
  server(conversationId('s2', 'c2'))
  await expect(next).resolves.toBe('c2')
  const closing = code(chat.conversation.identified({ timeoutMs: 60_000 }).then(() => chat.conversation.startNew()).then(() => chat.conversation.identified()))
  chat.close()
  expect(await closing).toBe('closed')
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

it.each(['server', 'startNew', 'away and back'])('a queued ask belongs to its original conversation (%s)', async change => {
  const { chat, server, submitted } = session()
  server(conversationId('s1', 'c1'))
  const first = code(chat.ask('one', { id: 'q1' }))
  const second = code(chat.ask('two', { id: 'q2' }))
  if (change === 'startNew') {
    chat.conversation.startNew()
    server({ type: 'session:created', sessionId: 's2' })
    server(conversationId('s2', 'c2'))
  } else {
    server(conversationId('s1', 'c2', 2))
    if (change === 'away and back') server(conversationId('s1', 'c1', 3))
  }
  await vi.advanceTimersByTimeAsync(0)
  expect(submitted().map(frame => frame.submissionId)).toEqual(['q1'])
  expect(await Promise.all([first, second])).toEqual(['changed', 'changed'])
  chat.close()
})

it.each([true, false])('two ask() calls get separate answers (conversation already named = %s)', async named => {
  const { chat, server, submitted } = session()
  if (named) server(conversationId('s1', 'c1'))
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  const first = chat.ask('one', { id: 'q1' })
  const second = chat.ask('two', { id: 'q2' })
  if (!named) server(conversationId('s1', 'c1'))
  await vi.advanceTimersByTimeAsync(0)
  // The second waits for the first: one turn cannot take both and give them one answer.
  expect(submitted().map((frame) => frame.submissionId)).toEqual(['q1'])
  server({ type: 'session:submission', id: 'q1', state: 'read', text: 'one' })
  server(activity('s1', true))
  server({ type: 'jsonl:entries', entries: [assistant('a1', 'answer one')] })
  server(activity('s1', false))
  await expect(first).resolves.toMatchObject({ text: 'answer one' })
  await vi.advanceTimersByTimeAsync(0)
  expect(submitted().map((frame) => frame.submissionId)).toEqual(['q1', 'q2'])
  server({ type: 'session:submission', id: 'q2', state: 'read', text: 'two' })
  server(activity('s1', true))
  server({ type: 'jsonl:entries', entries: [assistant('a2', 'answer two')] })
  server(activity('s1', false))
  await expect(second).resolves.toMatchObject({ text: 'answer two' })
  chat.close()
})

it('an ask() whose turn ends with a reply of thinking only resolves with it', async () => {
  const { chat, server } = session()
  server(conversationId('s1', 'c1'))
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  const answer = chat.ask('think', { id: 'q1' })
  server({ type: 'session:submission', id: 'q1', state: 'read', text: 'think' })
  server(activity('s1', true))
  server({ type: 'jsonl:entries', entries: [{ type: 'assistant', uuid: 'u-t1', message: { id: 't1', role: 'assistant', content: [{ type: 'thinking', thinking: 'only this' }] } }] })
  server(activity('s1', false))
  await expect(answer).resolves.toMatchObject({ messageId: 't1', text: '', thinking: 'only this', final: true })
  chat.close()
})
it('an ask() whose fast turn ends before the "read" receipt still gets its answer', async () => {
  const { chat, server } = session()
  server(conversationId('s1', 'c1'))
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  // A reply of an earlier turn, finishing as the message goes: never this answer.
  const answer = chat.ask('quick', { id: 'q1' })
  server({ type: 'jsonl:entries', entries: [assistant('old', 'an earlier reply')] })
  server(activity('s1', true))
  server({ type: 'jsonl:entries', entries: [assistant('a1', 'the quick answer')] })
  server(activity('s1', false))
  // The engine took the message; the server confirms it only now.
  server({ type: 'session:submission', id: 'q1', state: 'read', text: 'quick' })
  await expect(answer).resolves.toMatchObject({ messageId: 'a1', text: 'the quick answer' })
  chat.close()
})
