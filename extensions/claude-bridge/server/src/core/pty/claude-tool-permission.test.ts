import { beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { sendToClient } from './session-io'
import { answerNativePermission, endNativePermissions } from './claude-tool-permission'
import { notePlanTranscript } from './plan-transcript'
import { bridgeStatusHookMatchers } from '../hooks/bridge-status-hooks'
import type { HookInputPayload } from '../hooks/types'

// Live 10.12 (stand 6.3.249, client 1.0.173 and later): a chat in Accept edits
// asked Claude to run Bash; the CLI asked in its terminal dialog and the chat
// showed only a spinner. A permission request must be answerable from the chat.

vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn(), on: vi.fn(), off: vi.fn() } }))
vi.mock('../hooks/bridge-lifecycle', () => ({ runObservedLifecycle: vi.fn() }))
vi.mock('./claude-permissions', () => ({
  isClaudeMode: () => true,
  launchedClaudeMode: () => undefined,
  noteClaudeModeSet: vi.fn(),
  nativeClaudePermissions: vi.fn(),
}))

type Frame = { type: string; requestId?: string; toolName?: string; message?: string; permission?: unknown }
const sent = () => vi.mocked(sendToClient).mock.calls.map(([, msg]) => msg as Frame)
const claude = () => ({ id: 's', ws: {}, pendingElicitations: new Map() }) as unknown as PtySession
const card = (session: PtySession) => session.pendingElicitations.values().next().value!
const rule = [{ type: 'addRules', rules: [{ toolName: 'WebSearch' }], behavior: 'allow', destination: 'session' }]
const search = (suggestions?: unknown[]) =>
  ({
    hook_event_name: 'PermissionRequest',
    session_id: 'n',
    tool_name: 'WebSearch',
    tool_input: { query: 'perm check' },
    ...(suggestions ? { permission_suggestions: suggestions } : {}),
  }) as HookInputPayload
const decision = (behavior: string, extra: object) => ({
  hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior, ...extra } },
})

beforeEach(() => vi.mocked(sendToClient).mockClear())

it("Bridge's PermissionRequest hook hears every tool, not only the plan", () => {
  const permission = bridgeStatusHookMatchers().filter((m) => m.event === 'PermissionRequest')
  expect(permission).toHaveLength(1)
  expect(permission[0]!.matcher.matcher ?? '*').toBe('*')
})

it('puts a tool Bridge does not gate on a permission card in the chat; Allow runs the tool', async () => {
  const session = claude()
  const answer = answerNativePermission(session, search(), new AbortController().signal)
  expect(sent()).toContainEqual(
    expect.objectContaining({
      type: 'elicitation:request',
      toolName: 'WebSearch',
      message: 'perm check',
      permission: { input: { query: 'perm check' }, always: false },
    }),
  )
  card(session).resolve({ action: 'accept' })
  expect(await answer).toEqual(decision('allow', { updatedInput: { query: 'perm check' } }))
  expect(session.pendingElicitations.size).toBe(0)
})

it("'Always' applies the CLI's own suggested rule for the session", async () => {
  const session = claude()
  const answer = answerNativePermission(session, search(rule), new AbortController().signal)
  expect(card(session).permission).toEqual(expect.objectContaining({ always: true }))
  card(session).resolve({ action: 'accept', content: { always: true } })
  expect(await answer).toEqual(
    decision('allow', {
      updatedInput: { query: 'perm check' },
      updatedPermissions: rule,
    }),
  )
})

it('Deny and Dismiss refuse the tool', async () => {
  for (const action of ['deny', 'dismiss'] as const) {
    const session = claude()
    const answer = answerNativePermission(session, search(), new AbortController().signal)
    card(session).resolve({ action })
    expect(await answer).toEqual(decision('deny', { message: expect.stringContaining('denied') }))
  }
})

it('an answer in the terminal first withdraws the card and leaves the decision to the CLI', async () => {
  const session = claude()
  const abort = new AbortController()
  const answer = answerNativePermission(session, search(), abort.signal)
  const { requestId } = sent().find((m) => m.type === 'elicitation:request')!
  abort.abort(new Error('answered in the terminal'))
  expect(await answer).toBeUndefined()
  expect(sent()).toContainEqual({ type: 'elicitation:resolved', requestId })
  expect(session.pendingElicitations.size).toBe(0)
})

it('the plan still goes to the plan card', async () => {
  const session = claude()
  const plan = { ...search(), tool_name: 'ExitPlanMode', tool_input: { plan: 'Do it.' } } as HookInputPayload
  void answerNativePermission(session, plan, new AbortController().signal)
  expect(sent()).toContainEqual(expect.objectContaining({ type: 'elicitation:request', toolName: 'ExitPlanMode' }))
  expect(card(session).permission).toBeUndefined()
})

// Bridge's own tools run behind the host's gate, which asks on its own card
// (Manual, or a command in Accept edits): the CLI's ask for the same call is
// answered at once, so one call never asks twice nor only in the terminal.
it("Bridge's own tool is left to the host's gate: allowed at once, no second card", async () => {
  const session = claude()
  const shell = {
    ...search(),
    tool_name: 'mcp__user-tools__Bash',
    tool_input: { command: 'echo x' },
  } as HookInputPayload
  expect(await answerNativePermission(session, shell, new AbortController().signal)).toEqual(
    decision('allow', { updatedInput: { command: 'echo x' } }),
  )
  expect(sent()).toEqual([])
})

// Live 10.12: answered in the terminal, the CLI ran the tool and ended the
// turn, but never cancelled Bridge's hook; the card stayed in the chat. The
// transcript records the tool's result wherever it was decided.
it("the tool's result in the transcript withdraws its card", async () => {
  const session = claude()
  const answer = answerNativePermission(session, search(), new AbortController().signal)
  const { requestId } = sent().find((m) => m.type === 'elicitation:request')!
  const use = { type: 'tool_use', id: 'toolu_1', name: 'WebSearch', input: { query: 'perm check' } }
  const other = { type: 'tool_use', id: 'toolu_2', name: 'WebSearch', input: { query: 'another' } }
  notePlanTranscript(session, [{ type: 'assistant', message: { content: [use, other] } }])
  notePlanTranscript(session, [
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_2' }] } },
  ])
  expect(session.pendingElicitations.size).toBe(1)
  notePlanTranscript(session, [
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1' }] } },
  ])
  expect(await answer).toBeUndefined()
  expect(sent()).toContainEqual({ type: 'elicitation:resolved', requestId })
  expect(session.pendingElicitations.size).toBe(0)
})

it('the end of the turn withdraws a permission card still open, not a question', async () => {
  const session = claude()
  const answer = answerNativePermission(session, search(), new AbortController().signal)
  session.pendingElicitations.set('question', {
    toolName: 'elicitation',
    message: '?',
    createdAt: 0,
    resolve: vi.fn(),
    reject: vi.fn(),
  })
  endNativePermissions(session)
  expect(await answer).toBeUndefined()
  expect([...session.pendingElicitations.keys()]).toEqual(['question'])
})
