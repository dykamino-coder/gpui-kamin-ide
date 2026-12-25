// Bridge holds a message from its acceptance until it reached the CLI or went
// back to its sender. The chat is not stopped meanwhile, so every way out must
// let the message go: one kept forever would keep its chat awake forever.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'

const failing = vi.hoisted(() => ({
  expansion: undefined as (() => undefined | Promise<undefined>) | undefined,
  note: undefined as (() => { text: string; accepted: () => void }) | undefined,
}))
vi.mock('./user-components', async (original) => {
  const real = await original<typeof import('./user-components')>()
  return {
    ...real,
    deliveredInvocation: (...args: Parameters<typeof real.deliveredInvocation>) =>
      failing.expansion ? failing.expansion() : real.deliveredInvocation(...args),
  }
})
vi.mock('./mcp-start-report', async (original) => ({
  ...(await original<typeof import('./mcp-start-report')>()),
  peekServerStartNote: () => failing.note?.() ?? null,
}))

import { closeSessionQueues } from './session-exit-queue'
import { setSessionPromptReady } from './session-input-coordinator'
import { submitTextToSession, writeInputToSession } from './session-io'
import { inputBudget } from './session-input-budget'
import { hibernationBlocker } from './session-hibernation'
import { sessionDeadline } from './session-policy'
import { sessionWork } from './session-work'

const MESSAGE = 'remember the harbour'
const neverBusy = {
  inflightCall: () => false,
  workingTask: () => false,
  runningShells: () => 0,
  childAlive: () => false,
}
let echo: ((data: string) => void) | undefined

function startSession() {
  const receipts: Array<Record<string, unknown>> = []
  const session = {
    id: 'exits',
    state: 'running',
    pty: {
      write: (data: string) => echo?.(data),
      onData: (callback: (data: string) => void) => {
        echo = callback
        return { dispose: () => (echo = undefined) }
      },
    },
    ws: {
      readyState: 1,
      bufferedAmount: 0,
      send: (raw: string) => {
        const frame = JSON.parse(raw)
        if (frame.type === 'session:submission' && frame.id === 'one') receipts.push(frame)
      },
    },
    lastActivityAt: new Date(),
    detachedAt: null,
    childSessions: [],
    pendingElicitations: new Map(),
  } as unknown as PtySession
  return { session, receipts }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  failing.expansion = undefined
  failing.note = undefined
  vi.useRealTimers()
})

type Chat = ReturnType<typeof startSession>
const promptComes = async ({ session }: Chat) => {
  setSessionPromptReady(session, true)
  await vi.advanceTimersByTimeAsync(5_000)
}
const refused = { state: 'cancelled', rejected: true }
const boom = () => {
  throw new Error('no space left on device')
}

it.each<{ exit: string; before?: (chat: Chat) => void; then: (chat: Chat) => unknown; last: object }>([
  { exit: 'typed into the CLI', then: promptComes, last: { state: 'fallback', committed: true } },
  {
    exit: 'typed after its client left',
    then: (chat) => {
      ;(chat.session.ws as { readyState: number }).readyState = 3
      return promptComes(chat)
    },
    last: { state: 'sending' },
  },
  { exit: 'dropped by Ctrl+C', then: ({ session }) => writeInputToSession(session, '\x03'), last: refused },
  {
    exit: 'waiting for the terminal when the CLI ends',
    then: ({ session }) => {
      session.state = 'exited'
      closeSessionQueues(session)
    },
    last: refused,
  },
  { exit: 'its command cannot be read', before: () => (failing.expansion = boom), then: () => {}, last: refused },
  {
    exit: 'its delivery fails at once',
    before: ({ session }) =>
      (failing.expansion = () =>
        void Object.defineProperty(session, 'conversation', { configurable: true, get: boom })),
    then: ({ session }) => void Object.defineProperty(session, 'conversation', { value: undefined }),
    last: refused,
  },
  {
    exit: 'refused by a hook',
    before: () => (failing.expansion = () => Promise.reject(new Error('blocked'))),
    then: () => vi.advanceTimersByTimeAsync(1),
    last: refused,
  },
  { exit: 'its text cannot be built', before: () => (failing.note = boom), then: promptComes, last: refused },
  {
    exit: 'too long once built',
    before: () => (failing.note = () => ({ text: 'x'.repeat(200_000), accepted: () => {} })),
    then: promptComes,
    last: refused,
  },
  {
    exit: 'sent, but its record failed',
    before: () => (failing.note = () => ({ text: 'note', accepted: boom })),
    then: promptComes,
    last: { state: 'fallback', committed: true },
  },
])('lets go of a message: $exit', async ({ before, then, last }) => {
  const chat = startSession()
  before?.(chat)
  submitTextToSession(chat.session, MESSAGE, 'one')
  await then(chat)
  expect(inputBudget(chat.session).holdsMessage()).toBe(false)
  expect(chat.receipts.at(-1)).toMatchObject(last)
  closeSessionQueues(chat.session)
})

it('may not put the chat to sleep between the message leaving and its turn starting', async () => {
  const limit = 15 * 60_000
  const chat = startSession()
  const decisions: unknown[] = []
  // The idle rule looks at the chat on every change, as the server's does.
  const stop = sessionDeadline(chat.session.id, 'test', (now) => {
    const idle = { ...neverBusy, liveWork: (session: PtySession) => sessionWork(session) ?? null }
    decisions.push(hibernationBlocker(chat.session, now, limit, idle))
    return undefined
  })
  submitTextToSession(chat.session, MESSAGE, 'one')
  // A slow hook, a file being written, a prompt that does not come.
  await vi.advanceTimersByTimeAsync(limit + 60_000)
  await promptComes(chat)
  expect(inputBudget(chat.session).holdsMessage()).toBe(false)
  expect(decisions.at(-1)).toBe('recent')
  expect(decisions).not.toContain(null)
  stop()
  closeSessionQueues(chat.session)
})
