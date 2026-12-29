import { beforeEach, expect, it, vi } from 'vitest'

// The server gives a waiting question up when its chat had no client for ten
// minutes, or when it restarts. The person never saw that: the card stays and
// its answer reaches the same conversation as a message, which wakes the chat.

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => void>() }))
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kaminide/host-compat', async (original) => ({ ...await original<object>(), ipcMain: {
  on: (channel: string, fn: (...args: any[]) => void) => ipc.handlers.set(channel, fn),
  off: (channel: string) => ipc.handlers.delete(channel),
} }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class { check() { return 'allow' } } }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({
  executeTool: vi.fn((name: string, input: Record<string, unknown>, options: { signal?: AbortSignal }) =>
    (name === 'ExitPlanMode' ? exitPlanMode : askUserQuestion)(input, { tabId: 'tab', signal: options?.signal })),
}))
import { PLAN_APPROVED, PLAN_REJECTED } from '@kamin/bridge-contracts/plan-approval'
import { askUserQuestion, exitPlanMode, setupUiTools } from '@kamin/bridge-host/main/mcp/tools/ui-tools'
import { manager } from './connection-test-manager'

const page: Array<[string, unknown, any]> = []
const channel = (name: string) => page.filter(([at]) => at === name).map(([, , data]) => data)
const cardId = () => channel('ask-user-question').at(-1).requestId as string
const answer = (text: string) => ipc.handlers.get('ask-user-response')!({}, cardId(), text, 'tab')
const taken = vi.fn((_tab: string, _text: string) => true)
const approve = vi.fn(() => true)

async function asked(toolName = 'AskUserQuestion', input: Record<string, unknown> = { question: 'Which color?' }) {
  const { m, internal } = manager({})
  const says = (frame: object) => internal.session.dispatchMessage(frame)
  const session = (sessionId: string, conversationId = 'chat') => {
    says({ type: 'session:created', sessionId, engine: 'claude' })
    says({ type: 'session:conversation-id', sessionId, conversationId })
  }
  setupUiTools({ isDestroyed: () => false, webContents: { send: (...args: any) => page.push(args) } } as any,
    () => 'tab', () => approve, undefined, {
      conversation: () => m.getConversationId() ?? undefined, send: taken,
      hold: (_tab, ...card) => m.leftCards.hold(...card),
    })
  session('s1')
  says({ type: 'mcp:call', requestId: 'call', toolName, input })
  await vi.waitFor(() => expect(channel('ask-user-question')).toHaveLength(1))
  return { session, says }
}
let written = 0
const rows = (...entries: object[]) => ({ type: 'jsonl:entries', entries: entries.map((entry) => ({ uuid: `row-${written++}`, ...entry })) })
const typed = (content: string) => ({ type: 'user', message: { role: 'user', content } })

beforeEach(() => {
  page.length = 0
  taken.mockReset().mockReturnValue(true)
  approve.mockClear()
})

it('sends the answer as a message when the session ended while the card was open', async () => {
  const { session } = await asked()
  session('s2')
  expect(channel('ask-user-resolved')).toEqual([])
  answer('Blue')
  expect(taken.mock.calls.map((call) => call.slice(0, 2))).toEqual([['tab', 'You asked: Which color?\nMy answer: Blue']])
  expect(channel('ask-user-resolved')).toHaveLength(1)
  answer('Red')
  expect(taken).toHaveBeenCalledOnce()
})

it('sends an answer the old session never took', async () => {
  const { session } = await asked()
  answer('Blue')
  await new Promise((done) => setTimeout(done, 0))
  expect(taken).not.toHaveBeenCalled()
  session('s2')
  expect(taken.mock.calls.map((call) => call.slice(0, 2))).toEqual([['tab', 'You asked: Which color?\nMy answer: Blue']])
})

it('opens the card again when the chat cannot take the message yet', async () => {
  const { session } = await asked()
  session('s2')
  taken.mockReturnValueOnce(false)
  answer('Blue')
  expect(channel('question-undelivered')).toEqual([expect.objectContaining({ kind: 'askUser' })])
  answer('Blue')
  expect(taken).toHaveBeenCalledTimes(2)
  expect(channel('ask-user-resolved')).toHaveLength(1)
})

it('takes the card away when the server withdraws the question or another chat opens', async () => {
  const { says } = await asked()
  says({ type: 'mcp:cancel', requestId: 'call' })
  expect(channel('ask-user-resolved')).toHaveLength(1)
  page.length = 0
  const { session } = await asked()
  session('s2')
  session('s3', 'another-chat')
  answer('Blue')
  expect(taken).not.toHaveBeenCalled()
})

it.each([
  ['AskUserQuestion', { question: 'Which color?' }],
  ['ExitPlanMode', { plan: 'Step one' }],
])('takes the card of %s away when the person writes something else instead', async (toolName, input) => {
  const { session, says } = await asked(toolName, input)
  says(rows({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'c', name: `mcp__bridge__${toolName}`, input }] } }))
  session('s2')
  // The CLI records the end of the call: the card waits on.
  says(rows({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c', is_error: true, content: '[Tool call interrupted: x]' }] } }))
  expect(channel('ask-user-resolved')).toEqual([])
  says(rows(typed('Never mind')))
  expect(channel('ask-user-resolved')).toEqual([{ requestId: cardId() }])
  answer('Blue')
  expect(taken).not.toHaveBeenCalled()
})

it.each([[PLAN_APPROVED, 1, /approve the plan\. Carry it out/], [PLAN_REJECTED, 0, /Step one\n\nI do not approve the plan\./], ['Add tests', 0, /do not approve it yet: Add tests/]] as const)(
  'tells the chat the decision about a plan: %s', async (decision, approvals, says) => {
    const { session } = await asked('ExitPlanMode', { plan: 'Step one' })
    session('s2')
    approve.mockClear()
    answer(decision)
    expect(approve).toHaveBeenCalledTimes(approvals)
    expect(taken.mock.calls[0]![1]).toMatch(says)
  })
