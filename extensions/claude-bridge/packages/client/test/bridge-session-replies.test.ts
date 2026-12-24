// A program reads the engine's answers from the public session, typed: the
// reply as it streams and once committed, the turn starting and ending, and
// ask() for one message's answer. History replays and subagents are not
// the chat's new reply.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BridgeSession, SessionError, type AssistantReply, type TurnChange } from '../index.js'
import { fakeSockets } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function session() {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token: 'tok', cwd: '/work', socket: net.factory })
  const replies: AssistantReply[] = []
  const turns: TurnChange[] = []
  chat.onReply((reply) => replies.push(reply))
  chat.onTurn((turn) => turns.push(turn))
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  const server = (frame: Record<string, unknown>) => net.latest().frame(frame)
  return { chat, net, replies, turns, server }
}

const assistant = (id: string, text: string, extra: Record<string, unknown> = {}) => ({
  type: 'assistant',
  uuid: `u-${id}`,
  message: { id, role: 'assistant', content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text }] },
  ...extra,
})
const activity = (isWorking: boolean) => ({ type: 'session:activity', sessionId: 's1', isWorking })

it('streams a reply, then commits it once; a replay and a subagent are not new replies', () => {
  const { chat, replies, server } = session()
  server({ type: 'jsonl:entries', entries: [assistant('old', 'from before')] })
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  server({ type: 'streaming:entry', sessionId: 's1', entry: { __streaming: true, message: { id: 'm1', content: [{ type: 'text', text: 'He' }] } } })
  server({ type: 'streaming:delta', sessionId: 's1', msgId: 'm1', blockIdx: 0, appendText: 'llo', kind: 'text' })
  server({ type: 'streaming:entry', sessionId: 's1', entry: { __streaming: true, isSidechain: true, message: { id: 'sub', content: [{ type: 'text', text: 'x' }] } } })
  // The engine wrote its transcript only now: the server replays it, the live turn with it.
  server({ type: 'jsonl:status', status: 'watching', replayComplete: false })
  server({ type: 'jsonl:entries', entries: [assistant('m0', 'older'), assistant('m1', 'Hello'), assistant('sub', 'agent', { isSidechain: true })] })
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  server({ type: 'jsonl:entries', entries: [assistant('m1', 'Hello')] }) // repeated after a reconnect
  expect(replies.map(({ messageId, text, final, replayed }) => [messageId, text, final, replayed])).toEqual([
    ['old', 'from before', true, true],
    ['m1', 'He', false, false],
    ['m1', 'Hello', false, false],
    ['m0', 'older', true, true],
    ['m1', 'Hello', true, false],
  ])
  expect(replies[4]!.thinking).toBe('hm')
  chat.close()
})

it('a new conversation starts with no turn and no memory of the old one', () => {
  const { chat, replies, turns, server } = session()
  server({ type: 'session:conversation-id', sessionId: 's1', conversationId: 'c1', revision: 1 })
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  server(activity(true))
  server({ type: 'jsonl:entries', entries: [assistant('m1', 'in c1')] })
  server({ type: 'jsonl:entries', entries: [assistant('m1', 'in c1')] }) // a repeat on reconnect: not new
  expect(replies.filter((reply) => reply.final)).toHaveLength(1)
  expect(chat.working).toBe(true)
  // The server moves the session to another conversation (a fork carries the same record ids).
  server({ type: 'session:conversation-id', sessionId: 's1', conversationId: 'c2', revision: 2 })
  expect(chat.working).toBe(false)
  expect(turns.at(-1)).toEqual({ working: false })
  server({ type: 'jsonl:entries', entries: [assistant('m1', 'in c1')] })
  const finals = replies.filter((reply) => reply.final)
  expect(finals.map((reply) => reply.conversationId)).toEqual(['c1', 'c2'])
  chat.close()
})
it('reports a turn starting and ending once each', () => {
  const { chat, turns, server } = session()
  server(activity(true))
  server(activity(true))
  server(activity(false))
  expect(turns).toEqual([{ working: true }, { working: false }])
  expect(chat.working).toBe(false)
  chat.close()
})

it.each(['claude', 'codex', 'antigravity'])('%s keeps child records out of onReply and ask even without isSidechain', async engine => {
  const { chat, server, replies } = session()
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  const answer = chat.ask('question', { id: 'q' })
  server({ type: 'session:submission', id: 'q', state: 'read', text: 'question' })
  server(activity(true))
  server({ type: 'jsonl:entries', entries: [assistant('main', 'main answer', { engine })] })
  const child = assistant('child', 'child answer', { engine, agentId: 'reviewer' })
  const stream = assistant('child', 'child stream', { engine, subagentId: 'reviewer', __streaming: true })
  server({ type: 'streaming:entry', sessionId: 's1', entry: stream })
  server({ type: 'streaming:delta', sessionId: 's1', msgId: 'child', blockIdx: 1, appendText: '!', kind: 'text' })
  server({ type: 'jsonl:entries', entries: [child] })
  server(activity(false))
  await expect(answer).resolves.toMatchObject({ messageId: 'main', text: 'main answer' })
  expect(replies.map(reply => reply.text)).toEqual(['main answer'])
  chat.close()
})

it('ask() answers with the committed reply of the turn that took the message', async () => {
  const { chat, net, server } = session()
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  server(activity(true)) // an earlier turn still runs
  const answer = chat.ask('question', { id: 'q1' })
  expect(net.latest().sent.at(-1)).toMatchObject({ type: 'session:submitText', submissionId: 'q1' })
  server({ type: 'jsonl:entries', entries: [assistant('earlier', 'not this one')] })
  server(activity(false))
  server({ type: 'session:submission', id: 'q1', state: 'read', text: 'question' })
  server(activity(true))
  server({ type: 'jsonl:entries', entries: [assistant('a1', 'thinking out loud')] })
  server({ type: 'jsonl:entries', entries: [assistant('a2', 'the answer')] })
  let settled = false
  void answer.then(() => (settled = true))
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(false) // the turn still runs
  server(activity(false))
  await expect(answer).resolves.toMatchObject({ messageId: 'a2', text: 'the answer', final: true })
  chat.close()
})

it('joins one message written as several records: ask() gets its text, a repeat and a replay add nothing', async () => {
  const { chat, net, replies, server } = session()
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  const part = (uuid: string, block: Record<string, unknown>, parentUuid?: string) => ({
    type: 'assistant', uuid, ...(parentUuid ? { parentUuid } : {}), message: { id: 'm1', role: 'assistant', content: [block] },
  })
  const thinking = part('u1', { type: 'thinking', thinking: 'plan' })
  const text = part('u2', { type: 'text', text: 'the answer' }, 'u1')
  const answer = chat.ask('question', { id: 'q1' })
  server({ type: 'session:submission', id: 'q1', state: 'read', text: 'question' })
  server(activity(true))
  server({ type: 'jsonl:entries', entries: [thinking] })
  server({ type: 'jsonl:entries', entries: [text] }) // the next frame
  server({ type: 'jsonl:entries', entries: [text] }) // repeated
  server(activity(false))
  await expect(answer).resolves.toMatchObject({ messageId: 'm1', text: 'the answer', thinking: 'plan', final: true })
  // The transport drops; the server replays the journal on resume.
  net.latest().drop()
  await vi.advanceTimersByTimeAsync(1000)
  net.latest().open()
  server({ type: 'session:created', sessionId: 's1' })
  server({ type: 'jsonl:status', status: 'watching', replayComplete: false })
  server({ type: 'jsonl:entries', entries: [thinking, text] })
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  expect(replies.map(({ text, thinking, final }) => [text, thinking, final])).toEqual([
    ['', 'plan', true],
    ['the answer', 'plan', true],
  ])
  chat.close()
})

it('ask() fails with `returned` when the message comes back unsent', async () => {
  const { chat, server } = session()
  const answer = chat.ask('question', { id: 'q2' })
  server({ type: 'session:submission', id: 'q2', state: 'cancelled', warning: 'Returned by Escape' })
  await expect(answer).rejects.toMatchObject({ name: 'SessionError', code: 'returned', message: 'Returned by Escape' })
  await expect(answer).rejects.toBeInstanceOf(SessionError)
  chat.close()
})

it('drops a streaming reply when the conversation changes', () => {
  const { chat, replies, server } = session()
  server({ type: 'session:conversation-id', conversationId: 'c1', revision: 1, sessionId: 's1' })
  server({ type: 'streaming:entry', sessionId: 's1', entry: { __streaming: true, message: { id: 'm1', content: [{ type: 'text', text: 'a' }] } } })
  chat.conversation.startNew()
  server({ type: 'session:created', sessionId: 's2' }) // the new conversation's session
  server({ type: 'streaming:delta', sessionId: 's2', msgId: 'm1', blockIdx: 0, appendText: 'b', kind: 'text' })
  expect(replies.map((reply) => reply.text)).toEqual(['a'])
  chat.close()
})

it('keeps string snapshots and mixed committed parts through repeated delivery', () => {
  const { chat, replies, server } = session()
  server({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  server({ type: 'streaming:entry', sessionId: 's1', entry: { __streaming: true, message: { id: 'mixed', content: 'First' } } })
  server({ type: 'streaming:delta', sessionId: 's1', msgId: 'mixed', blockIdx: 0, appendText: ' part', kind: 'text' })
  const first = assistant('mixed', '', { uuid: 'a', message: { id: 'mixed', role: 'assistant', content: 'First' } })
  const second = assistant('mixed', 'Second', { uuid: 'b' })
  server({ type: 'jsonl:entries', entries: [first, second, first] })
  expect(replies.map(({ final, text }) => [final, text])).toEqual([
    [false, 'First'], [false, 'First part'], [true, 'First'], [true, 'First\nSecond'],
  ])
  expect(replies.at(-1)?.thinking).toBe('hm')
  chat.close()
})
