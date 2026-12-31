// codex-cli 0.179.0 v2 notification shapes, in the order seen during a proxy outage.
// No endpoint, account data or real thread identifiers.
import { expect, it, vi } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { turnEndNotice } from '@kamin/bridge-client/chat-view'
import { CodexEventNormalizer } from '../codex/normalize'
import { CodexTranscriptProjector, type CodexTranscriptEntry } from '../codex/transcript'
import type { CodexSessionBinding } from './codex-session-binding'
import { CodexThreadEvents } from './codex-thread-events'
import { CodexLiveStream } from './codex-live-stream'

vi.mock('./session-io', () => ({
  trySendToClient: (sink: unknown[], frame: unknown) => {
    sink.push(structuredClone(frame))
    return 'sent'
  },
  sendToClient: (sink: unknown[], frame: unknown) => sink.push(frame),
}))
vi.mock('../hooks/bridge-lifecycle', () => ({ runObservedLifecycle: vi.fn(), turnEndHook: vi.fn() }))
vi.mock('../stats/api-errors', () => ({ recordApiError: vi.fn(), providerErrorType: vi.fn() }))

const network = 'unexpected status 502 Bad Gateway: connect EHOSTUNREACH'
const warning = {
  text: expect.stringMatching(/check.*proxy/i),
  details: 'Falling back from WebSockets to HTTPS transport. ' + network,
}
const turn = {
  id: 'a',
  clientTurnId: null,
  rootTurnId: null,
  items: [],
  itemsView: 'full',
  startedAt: 0,
  completedAt: null,
  durationMs: null,
  status: 'inProgress',
  error: null,
}
function fixture() {
  const normalizer = new CodexEventNormalizer(() => 0)
  const projector = new CodexTranscriptProjector()
  const rows: CodexTranscriptEntry[] = []
  const frames: Array<{ type: string; reconnect: unknown }> = []
  let emit!: (event: AgentEvent) => void
  const agent = {
    events: {
      subscribe: (fn: typeof emit) => {
        emit = fn
      },
    },
    subagents: { subscribe: vi.fn() },
    conversationId: () => 't',
  }
  const session = { id: 's', ws: frames }
  const chat = {
    agent,
    session,
    turns: { observe: vi.fn() },
    messages: { uploads: { project: (e: AgentEvent) => e } },
    transcripts: { journal: { add: (e: AgentEvent) => rows.push(...projector.project(e)) } },
    activity: vi.fn(),
    pushPlanLimits: vi.fn(),
    toConsole: vi.fn(),
    queue: { refresh: vi.fn(), next: vi.fn() },
    stream: new CodexLiveStream(session as unknown as CodexSessionBinding['session']),
    plan: { turnEnded: vi.fn() },
  }
  const events = new CodexThreadEvents(chat as unknown as CodexSessionBinding)
  events.follow(chat.agent as unknown as CodexSessionBinding['agent'])
  function notify(method: string, params: object) {
    normalizer.normalize(method, { threadId: 't', ...params }).forEach(emit)
  }
  function error(message: string, willRetry: boolean, codexErrorInfo: unknown = null) {
    const error = { message, codexErrorInfo, additionalDetails: null, misalignment: null }
    notify('error', { turnId: 'a', willRetry, error })
    return error
  }
  notify('turn/started', { turn })
  return { events, rows, frames, notify, error }
}

it('restarts the counter on fallback, keeps only one final error after 153 seconds', () => {
  const { notify, rows, error, frames, events } = fixture()
  for (let n = 2; n <= 5; n++) error(`Reconnecting… ${n}/5`, true)
  notify('warning', { message: warning.details })
  for (let n = 1; n <= 5; n++) error(`Reconnecting… ${n}/5`, true)
  expect(rows).toEqual([])
  expect(frames[0]).toMatchObject({ type: 'streaming:status', reconnect: { attempt: 2, limit: 5 } })
  expect(frames[4]?.reconnect).toEqual({ warning })
  expect(frames[5]?.reconnect).toEqual({ attempt: 1, limit: 5, warning })
  events.replayRetry()
  expect(frames.at(-1)?.reconnect).toEqual({ attempt: 5, limit: 5, warning })
  const failure = error(network, false, { httpConnectionFailed: { httpStatusCode: 502 } })
  expect(frames.at(-1)?.reconnect).toBeNull()
  notify('turn/completed', {
    turn: { ...turn, status: 'failed', error: failure, completedAt: 153, durationMs: 153000 },
  })
  expect(rows).toHaveLength(1)
  expect(turnEndNotice(rows[0]!)).toMatchObject({ text: expect.stringMatching(/check.*proxy/i), details: network })
})

it('uses the protocol flag regardless of wording and clears the warning on the first response', () => {
  const { notify, rows, error, frames } = fixture()
  notify('warning', { message: 'Other warning' })
  error('Transient error', true)
  expect(frames.at(-1)?.reconnect).toEqual({})
  notify('warning', { message: warning.details })
  error('Another attempt 3/5', true)
  expect(frames.at(-1)?.reconnect).toEqual({ attempt: 3, limit: 5, warning })
  notify('item/agentMessage/delta', { turnId: 'a', itemId: 'm', delta: '' })
  expect(frames.at(-1)?.reconnect).toEqual({ attempt: 3, limit: 5, warning })
  notify('item/agentMessage/delta', { turnId: 'a', itemId: 'm', delta: 'OK' })
  expect(frames.filter((f) => f.type === 'streaming:status').at(-1)?.reconnect).toBeNull()
  notify('turn/completed', { turn: { ...turn, status: 'completed' } })
  expect(rows.map((row) => row.content ?? row.type)).toEqual(['Other warning', 'assistant'])
})

it('journals the visible text when the turn is interrupted without a final item', () => {
  const { notify, rows } = fixture()
  notify('item/agentMessage/delta', { turnId: 'a', itemId: 'm', delta: 'Partial' })
  notify('turn/completed', { turn: { ...turn, status: 'interrupted' } })
  expect(rows.filter((row) => row.type === 'assistant')).toMatchObject([
    { message: { content: [{ text: 'Partial' }] } },
  ])
})

it('keeps a partial reply once before the final error across a retry', () => {
  const { notify, rows, error } = fixture()
  notify('item/agentMessage/delta', { turnId: 'a', itemId: 'm', delta: 'Partial' })
  error('Reconnecting… 2/5', true)
  notify('warning', { message: warning.details })
  expect(rows).toEqual([])
  const failure = error(network, false)
  notify('turn/completed', { turn: { ...turn, status: 'failed', error: failure } })
  expect(rows).toMatchObject([
    { type: 'assistant', message: { content: [{ text: 'Partial' }] } },
    { type: 'system', level: 'error', content: network },
  ])
})

it('clears on a tool or interruption and keeps the model switch for exhausted quota', () => {
  const { notify, error, frames, rows } = fixture()
  error('Reconnecting… 2/5', true)
  notify('item/started', { turnId: 'a', item: { id: 'c', type: 'commandExecution', command: 'test' } })
  expect(frames.at(-1)?.reconnect).toBeNull()
  error('Reconnecting… 3/5', true)
  notify('turn/completed', { turn: { ...turn, status: 'interrupted' } })
  expect(frames.at(-1)?.reconnect).toBeNull()
  notify('turn/started', { turn: { ...turn, id: 'b' } })
  const failure = {
    message: 'You have hit your usage limit.',
    codexErrorInfo: 'usageLimitExceeded',
    additionalDetails: null,
    misalignment: null,
  }
  notify('error', { turnId: 'b', error: failure, willRetry: false })
  notify('turn/completed', { turn: { ...turn, id: 'b', status: 'failed', error: failure } })
  expect(turnEndNotice(rows.at(-1)!)).toMatchObject({ kind: 'rate_limit', action: 'switch-model' })
})
