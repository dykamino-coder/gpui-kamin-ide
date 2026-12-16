// The conversation identity rules every client shares (INC-2026-0070), and the
// ordering of identity announcements: stale and repeated ones never move a tab.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BridgeSession, ConversationIdentity, MAX_RESUME_FAILURES_BEFORE_FRESH, RESUME_LOOP_ALIVE_MS, type IdentityRecord } from '../index.js'
import { fakeSockets } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function identity(id: string | null = null) {
  const log: IdentityRecord[] = []
  let now = 1000
  const it = new ConversationIdentity(id, (entry) => log.push(entry), () => now)
  return { it, log, advance: (ms: number) => (now += ms) }
}

it('adopts newer revisions only; stale, foreign and repeated announcements change nothing', () => {
  const { it: tab } = identity('A')
  expect(tab.announce('B', { revision: 2, sessionId: 's1' }, 's1')).toEqual({
    kind: 'adopted',
    id: 'B',
    previous: 'A',
    changed: true,
    ack: { sessionId: 's1', revision: 2 },
  })
  // The engine switch publishing the old conversation late: never back to A.
  expect(tab.announce('A', { revision: 1, sessionId: 's1' }, 's1')).toEqual({ kind: 'stale' })
  expect(tab.announce('A', { revision: 2, sessionId: 's1' }, 's1')).toEqual({ kind: 'stale' })
  expect(tab.announce('A', { revision: 3, sessionId: 'old' }, 's1')).toEqual({ kind: 'stale' })
  expect(tab.announce('A', { revision: 0, sessionId: 's1' }, 's1')).toEqual({ kind: 'stale' })
  expect(tab.conversationId).toBe('B')
  // The same identity again: acknowledged again, nothing else.
  expect(tab.announce('B', { revision: 2, sessionId: 's1' }, 's1')).toEqual({
    kind: 'repeated',
    id: 'B',
    ack: { sessionId: 's1', revision: 2 },
  })
  expect(tab.stamp).toEqual({ sessionId: 's1', revision: 2 })
  // A new server session starts its own revisions.
  expect(tab.announce('C', { revision: 1, sessionId: 's2' }, 's2')).toMatchObject({ kind: 'adopted', previous: 'B' })
  // Servers without revisions: adopted as they come.
  expect(tab.announce('C', {}, 's2')).toEqual({ kind: 'adopted', id: 'C', previous: 'C', changed: false })
})

it('a resume the server could not find holds the stored id until the user chooses', () => {
  const { it: tab, log } = identity('A')
  tab.notFound()
  expect(tab.parked).toBe(true)
  expect(tab.holdFor(false)).toBeNull()
  expect(tab.announce('fresh', {}, 's1')).toEqual({ kind: 'held', id: 'fresh' })
  expect(tab.conversationId).toBe('A')
  expect(tab.resumeTarget()).toBe('A')
  expect(tab.startNew()).toBe(true)
  expect(tab.startNew()).toBe(false)
  expect(tab.resumeTarget()).toBeNull()
  expect(tab.confirmed()).toEqual({ startedNew: true })
  expect(tab.conversationId).toBeNull()
  expect(tab.hold).toBeNull()
  expect(log.map((entry) => entry.action)).toEqual(['bind', 'resume-not-found', 'hold', 'user-new', 'hold'])
})

it('fast resumed exits park after the limit; a session that lived resets the count', () => {
  const { it: tab, advance } = identity('A')
  for (let i = 1; i < MAX_RESUME_FAILURES_BEFORE_FRESH; i++) {
    tab.created()
    advance(100)
    expect(tab.exited()).toBe(false)
  }
  tab.created()
  advance(RESUME_LOOP_ALIVE_MS)
  expect(tab.exited()).toBe(false) // lived: not a loop
  for (let i = 1; i <= MAX_RESUME_FAILURES_BEFORE_FRESH; i++) {
    tab.created()
    advance(100)
    expect(tab.exited()).toBe(i === MAX_RESUME_FAILURES_BEFORE_FRESH)
  }
  expect(tab.parked).toBe(true)
  expect(tab.offer('rapid-exit')).toBe(true)
  expect(tab.offer('rapid-exit')).toBe(false) // one notice per episode
  tab.retry()
  expect(tab.parked).toBe(false)
  expect(tab.offer('establish')).toBe(true)
  expect(tab.establishTimedOut(MAX_RESUME_FAILURES_BEFORE_FRESH - 1)).toBe(false)
  expect(tab.establishTimedOut(MAX_RESUME_FAILURES_BEFORE_FRESH)).toBe(true)
})

it('BridgeSession runs the same rules: acks, ignores a stale id, parks and starts a new conversation', () => {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'http://h', token: 't', conversationId: 'A', socket: net.factory })
  chat.connect()
  net.latest().open()
  expect(net.latest().last('session:resume')).toMatchObject({ conversationId: 'A' })
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  net.latest().frame({ type: 'session:conversation-id', conversationId: 'B', revision: 2, sessionId: 's1' })
  net.latest().frame({ type: 'session:conversation-id', conversationId: 'A', revision: 1, sessionId: 's1' })
  expect(chat.conversationId).toBe('B')
  expect(net.latest().sent.filter((frame) => frame.type === 'session:conversation-id-ack')).toEqual([
    { type: 'session:conversation-id-ack', conversationId: 'B', sessionId: 's1', revision: 2 },
  ])
  // Three resumes that die at once park the session.
  for (let i = 0; i < MAX_RESUME_FAILURES_BEFORE_FRESH; i++) {
    net.latest().frame({ type: 'session:created', sessionId: `s${i + 2}` })
    net.latest().frame({ type: 'session:exit', code: 1 })
  }
  vi.advanceTimersByTime(60_000)
  expect(chat.state).toMatchObject({ status: 'error', error: expect.stringContaining('keeps failing') })
  // The open socket carries the create: the server ends the session it had there.
  const sockets = net.sockets.length
  chat.conversation.startNew()
  expect(net.sockets).toHaveLength(sockets)
  expect(net.latest().last('session:create')).toMatchObject({ previousSessionId: `s${MAX_RESUME_FAILURES_BEFORE_FRESH + 1}` })
  // That ended session's exit is not this client's loss.
  net.latest().frame({ type: 'session:exit', code: 0, sessionId: `s${MAX_RESUME_FAILURES_BEFORE_FRESH + 1}` })
  expect(chat.state.status).toBe('connected')
  net.latest().frame({ type: 'session:created', sessionId: 's9' })
  expect(chat.conversationId).toBeNull()
  expect(chat.state).toEqual({ status: 'authenticated', sessionId: 's9' })
  chat.close()
})

it('a new conversation on a new socket does not name the old session (the server would continue it)', () => {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'http://h', token: 't', conversationId: 'A', socket: net.factory })
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1', resumeNotFound: true })
  net.latest().drop()
  chat.conversation.startNew()
  net.latest().open()
  expect(net.latest().sent[0]).toMatchObject({ type: 'session:create' })
  expect(net.latest().sent[0]).not.toHaveProperty('previousSessionId')
  chat.close()
})
