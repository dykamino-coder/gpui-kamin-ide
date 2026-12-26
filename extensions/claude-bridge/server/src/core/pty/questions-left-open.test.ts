// A server that stops ends the CLI that asked, and the CLI drops its call. The
// person withdrew nothing: the client is told of no end, so the card stays.
import { beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { askInChat } from './chat-elicitation'
import { leaveQuestionsOpen } from './questions-left-open'
import { pendingMcpCalls, sendMcpCall } from './session-mcp-call'

vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))

let frames: { type: string }[]
let session: PtySession
beforeEach(() => {
  frames = []
  session = {
    id: 's',
    engine: 'claude',
    pendingElicitations: new Map(),
    ws: { readyState: 1, bufferedAmount: 0, send: (text: string) => frames.push(JSON.parse(text)) },
    mcpCallCount: 0,
    lastActivityAt: new Date(),
  } as unknown as PtySession
})
const ends = () =>
  frames.map(({ type }) => type).filter((type) => type === 'mcp:cancel' || type === 'elicitation:resolved')

async function askAndDrop(leaves: boolean) {
  const request = new AbortController()
  const question = sendMcpCall(session, 'AskUserQuestion', { questions: [] }, request.signal)
  const command = sendMcpCall(session, 'Bash', { command: 'sleep 9' }, request.signal)
  const plan = askInChat(session, { toolName: 'ExitPlanMode', message: '# Plan' }, request.signal)
  const form = askInChat(session, { toolName: 'mcp__form', message: '?' }, request.signal)
  const open =
    leaves &&
    leaveQuestionsOpen(
      session,
      [...pendingMcpCalls.values()].map(({ toolName }) => toolName),
    )
  request.abort()
  await Promise.allSettled([question, command, plan, form])
  return open
}

it('keeps the question and the plan on screen, and still stops the command', async () => {
  expect(await askAndDrop(true)).toBe(true)
  expect(ends()).toEqual(['mcp:cancel', 'elicitation:resolved'])
})

it('withdraws them all when only the call ended', async () => {
  await askAndDrop(false)
  expect(ends()).toEqual(['mcp:cancel', 'mcp:cancel', 'elicitation:resolved', 'elicitation:resolved'])
})

it('tells a turn with no question, or with nobody to see it, apart', () => {
  expect(leaveQuestionsOpen(session, ['Bash'])).toBe(false)
  expect(leaveQuestionsOpen({ ...session, ws: { readyState: 3 } } as never, ['ExitPlanMode'])).toBe(false)
})
