// How long a chat waited for the person, on the rows Bridge writes for ChatGPT
// and Antigravity, and in the result of a refused call for Claude.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { CodexTranscriptProjector } from '../codex/transcript'
import { AntigravityTranscript } from './antigravity-transcript'
import { root, rows, stepLine } from './antigravity-test-env.test-support'
import { askInChat } from './chat-elicitation'
import { holdForPerson } from './mcp-call-report'
import { failedAfterWait, hasQuestion, PersonWaits } from './person-waits'
import { handleMcpDenied, handleMcpResponse, pendingMcpCalls, sendMcpCall } from './session-mcp-call'

const T0 = Date.UTC(2026, 11, 24, 12)
const at = (seconds: number) => T0 + seconds * 1000
const clock = (seconds: number) => vi.setSystemTime(at(seconds))

let session: PtySession
let waits: PersonWaits
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  clock(0)
  session = {
    id: 'waits',
    ws: { readyState: 1, bufferedAmount: 0, send: () => {} },
    pendingElicitations: new Map(),
    lastActivityAt: new Date(),
    settingsDir: root,
  } as unknown as PtySession
  waits = new PersonWaits(session)
})
afterEach(() => {
  waits.dispose()
  pendingMcpCalls.clear()
  vi.useRealTimers()
})

function call(tool: string, id: string) {
  const answer = sendMcpCall(session, tool, {}, undefined, id)
  answer.catch(() => {})
  return answer
}
/** What the client reports: the calls it holds and those with an open card. */
const report = (held: string[], asking: string[] = []) => holdForPerson(session, new Set(asking), new Set(held))
const row = (uuid: string): JsonlEntry => ({ type: 'user', uuid, message: { role: 'user', content: 'x' } })
const spans = () => waits.onto([row('next')])[0]!.userWaits?.map(([from, to]) => [(from - T0) / 1000, (to - T0) / 1000])

it('counts a permission card from its report to the answer, allowed or denied', () => {
  void call('Bash', 'allowed')
  report(['allowed'])
  clock(2)
  report(['allowed'], ['allowed'])
  clock(2000)
  report(['allowed'])
  clock(2010)
  handleMcpResponse('allowed', { content: [] })
  expect(spans()).toEqual([[2, 2000]])
  void call('Write', 'denied')
  clock(2020)
  report(['denied'], ['denied'])
  clock(2050)
  handleMcpDenied('denied', 'User denied permission')
  clock(2060)
  expect(spans()).toEqual([[2020, 2050]])
  expect(spans()).toBeUndefined()
})

it('counts cards open together once, and splits a wait that is still open between two rows', () => {
  void call('Bash', 'a')
  void call('Bash', 'b')
  report(['a', 'b'], ['a'])
  clock(5)
  report(['a', 'b'], ['a', 'b'])
  clock(10)
  report(['a', 'b'], ['b'])
  clock(20)
  expect(spans()).toEqual([[0, 20]])
  clock(30)
  report(['a', 'b'])
  clock(40)
  expect(spans()).toEqual([[20, 30]])
})

it('keeps the wait open while the client that shows the card is away', () => {
  void call('Bash', 'a')
  report(['a'], ['a'])
  clock(5)
  holdForPerson(session)
  clock(60)
  report(['a'], ['a'])
  clock(90)
  report(['a'])
  expect(spans()).toEqual([[0, 90]])
})

it('counts a question of AskUserQuestion and a card the server asks', async () => {
  void call('AskUserQuestion', 'question')
  clock(7)
  handleMcpResponse('question', { content: [] })
  clock(8)
  const stop = new AbortController()
  const asked = askInChat(session, { toolName: 'Bash', message: 'echo' }, stop.signal).catch(() => {})
  clock(20)
  stop.abort()
  await asked
  clock(25)
  expect(spans()).toEqual([
    [0, 7],
    [8, 20],
  ])
})

it('leaves other sessions and rows the chat does not draw alone', () => {
  void sendMcpCall({ ...session, id: 'other' } as PtySession, 'AskUserQuestion', {}, undefined, 'q').catch(() => {})
  clock(5)
  expect(spans()).toBeUndefined()
  void call('AskUserQuestion', 'mine')
  clock(9)
  handleMcpResponse('mine', {})
  expect(waits.onto([{ type: 'system', uuid: 'usage' }])).toEqual([{ type: 'system', uuid: 'usage' }])
  expect(spans()).toEqual([[5, 9]])
})

it('ChatGPT: the wait is on the rows of the call, which are written once it ends', () => {
  void call('Bash', 'c')
  report(['c'], ['c'])
  clock(100)
  report(['c'])
  clock(103)
  const event = {
    kind: 'tool.completed',
    threadId: 't',
    turnId: 'u',
    id: 'call_1',
    at: Date.now(),
    tool: { source: 'mcp', server: 'bridge', name: 'Bash' },
    status: 'completed',
    input: {},
    output: [{ type: 'text', text: 'ok' }],
  } as unknown as AgentEvent
  const written = waits.onto(new CodexTranscriptProjector().project(event))
  expect(written).toHaveLength(2)
  expect(written[0]!.userWaits).toEqual([[at(0), at(100)]])
  expect(written[1]!.userWaits).toBeUndefined()
})

it('Antigravity: the wait is on the next row of its projection', () => {
  const input = path.join(root, 'native', 'transcript.jsonl')
  const output = path.join(root, 'waits.jsonl')
  fs.mkdirSync(path.dirname(input), { recursive: true })
  fs.writeFileSync(input, stepLine('USER_INPUT', { step_index: 0, content: 'go' }))
  const transcript = new AntigravityTranscript(input, output, 'native', () => {})
  transcript.waits = waits
  transcript.drain()
  void call('Bash', 'c')
  report(['c'], ['c'])
  clock(100)
  report(['c'])
  fs.appendFileSync(input, stepLine('PLANNER_RESPONSE', { step_index: 1, content: 'done' }))
  transcript.drain()
  expect(rows(output).map((entry) => entry.userWaits)).toEqual([undefined, [[at(0), at(100)]]])
  // The file length the cursor holds is the one written.
  expect(() => new AntigravityTranscript(input, output, 'native', () => {}).drain()).not.toThrow()
  expect(rows(output)).toHaveLength(2)
})

it('Claude: a refused call says how long its card was open; one refused by a rule does not', async () => {
  const refused = call('Bash', 'refused')
  clock(1)
  report(['refused'], ['refused'])
  clock(61)
  handleMcpDenied('refused', 'User denied permission')
  await expect(refused).rejects.toMatchObject({
    message: 'Tool denied by user: User denied permission',
    waitedMs: 60_000,
  })
  const ruled = call('Bash', 'ruled')
  report(['ruled'])
  clock(70)
  handleMcpDenied('ruled', 'Permission denied by policy')
  await expect(ruled).rejects.toMatchObject({ waitedMs: 0 })
})

it('Claude: a shell task refused on its card answers with the wait; any other failure stays a protocol error', () => {
  clock(90)
  const error = { code: -32000, message: 'User denied permission' }
  expect(failedAfterWait({ error, person: { asked: true, ms: 0, since: at(30) } })).toEqual({
    content: [{ type: 'text', text: 'Error: User denied permission' }],
    isError: true,
    _meta: { 'bridge/userWaitMs': 60_000 },
  })
  expect(failedAfterWait({ error })).toBeUndefined()
})

it('keeps queued questions without counting a wait before their first delivery', () => {
  void call('AskUserQuestion', 'queued')
  const question = pendingMcpCalls.get('queued')!
  question.delivered = false
  expect(hasQuestion(session, 'pending')).toBe(true)
  expect(hasQuestion(session, 'delivered')).toBe(false)
  question.delivered = true
  expect(hasQuestion(session, 'delivered')).toBe(true)
  handleMcpResponse('queued', { content: [] })
  expect(hasQuestion(session, 'pending')).toBe(false)
})
