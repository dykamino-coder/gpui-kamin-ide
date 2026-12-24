// A tool call's deadline counts the work, not the person: while its permission
// card is open the clock stands. It runs again when the card is answered, and
// when the client that shows the card is gone, or the call would never end.
import 'reflect-metadata'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('./mcp-tasks', async (original) => ({
  ...(await original<object>()),
  mcpTasks: { workingIds: async () => new Set(), working: async () => [] },
}))

import { acceptCommandReport } from './commands'
import { detachSession, sessions } from './session-core'
import { pendingMcpCalls, rejectAllPending, sendMcpCall } from './session-mcp-call'
import type { PtySession } from '../types/pty'

const MINUTE = 60_000
const DEADLINE = 30 * MINUTE
let session: PtySession
let sent: Array<{ type: string; requestId?: string }>

const socket = () =>
  ({
    readyState: 1,
    bufferedAmount: 0,
    send: (raw: string) => sent.push(JSON.parse(raw)),
  }) as unknown as PtySession['ws']

beforeEach(() => {
  vi.useFakeTimers()
  sent = []
  session = {
    id: 'deadline',
    ws: socket(),
    state: 'running',
    mcpEndpoint: { id: 'owner' },
    mcpCallCount: 0,
    inputCount: 0,
    mcpInitialized: true,
    mcpLastError: null,
    lastActivityAt: new Date(),
    createdAt: new Date(),
    pendingElicitations: new Map(),
    childSessions: [],
    settingsDir: '',
    cliConversationId: null,
  } as unknown as PtySession
  sessions.set(session.id, session)
})
afterEach(() => {
  rejectAllPending('test cleanup')
  if (session.detachGraceTimer) clearTimeout(session.detachGraceTimer)
  sessions.clear()
  vi.useRealTimers()
})

/** A command call of the model, and how it ended. */
function call() {
  const ended = vi.fn()
  void sendMcpCall(session, 'Bash', { command: 'npm test' }).then(ended, (error: Error) => ended(error.message))
  const id = [...pendingMcpCalls.keys()].at(-1)!
  return { id, ended }
}
const report = (calls: Array<{ id: string; waiting?: true }>) =>
  acceptCommandReport(session, { calls: calls.map((entry) => ({ output: '', ...entry })), shells: [], instance: 'app' })
const timedOut = `MCP call timeout (${DEADLINE}ms): Bash`

it('does not end a call whose card waits for the person, and counts the rest after the answer', async () => {
  const { id, ended } = call()
  await vi.advanceTimersByTimeAsync(MINUTE)
  await report([{ id, waiting: true }])
  await vi.advanceTimersByTimeAsync(12 * 60 * MINUTE)
  expect(ended).not.toHaveBeenCalled()
  await report([{ id }])
  await vi.advanceTimersByTimeAsync(DEADLINE - MINUTE - 1)
  expect(ended).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(ended).toHaveBeenCalledWith(timedOut)
  expect(sent.at(-1)).toEqual({ type: 'mcp:cancel', requestId: id })
})

it('keeps the clock of the other calls running', async () => {
  const asked = call(),
    running = call()
  await report([{ id: asked.id, waiting: true }, { id: running.id }])
  await vi.advanceTimersByTimeAsync(DEADLINE)
  expect(running.ended).toHaveBeenCalledWith(timedOut)
  expect(asked.ended).not.toHaveBeenCalled()
})

it('runs again when the client leaves with the card open', async () => {
  const { id, ended } = call()
  await report([{ id, waiting: true }])
  await vi.advanceTimersByTimeAsync(5 * DEADLINE)
  detachSession(session.id)
  clearTimeout(session.detachGraceTimer!) // the detach window has its own end for calls
  await vi.advanceTimersByTimeAsync(DEADLINE)
  expect(ended).toHaveBeenCalledWith(timedOut)
})

it('stands again once the client is back with the card still open', async () => {
  const { id, ended } = call()
  await report([{ id, waiting: true }])
  detachSession(session.id)
  clearTimeout(session.detachGraceTimer!)
  await vi.advanceTimersByTimeAsync(MINUTE)
  session.ws = socket()
  await report([{ id, waiting: true }])
  await vi.advanceTimersByTimeAsync(5 * DEADLINE)
  expect(ended).not.toHaveBeenCalled()
  await report([{ id }])
  await vi.advanceTimersByTimeAsync(DEADLINE - MINUTE)
  expect(ended).toHaveBeenCalledWith(timedOut)
})

it('a client that names no waiting calls keeps the plain deadline', async () => {
  const { id, ended } = call()
  await report([{ id }])
  await vi.advanceTimersByTimeAsync(DEADLINE)
  expect(ended).toHaveBeenCalledWith(timedOut)
})
