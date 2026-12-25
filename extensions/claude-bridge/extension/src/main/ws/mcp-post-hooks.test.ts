// PP-1: a Bridge tool's post hooks run on this host before its result leaves it.
import { afterEach, expect, it, vi } from 'vitest'
import { handleMcpCall, type McpCallCtx } from './mcp-call-ctx.test-support'

const execute = vi.hoisted(() => vi.fn())
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: execute }))
afterEach(() => vi.clearAllMocks())

const SECRET = 'SYNTHETIC-SECRET-7731'
const hook = (hookId: string, required = false, event = 'PostToolUse') => ({
  hookId, event, command: `run-${hookId}`, timeoutMs: 1000, required,
  payload: { hook_event_name: event, session_id: 'native', tool_name: 'mcp__user-tools__Bash' },
})
const answer = (output: unknown, exitCode = 0) =>
  ({ stdout: output === undefined ? '' : JSON.stringify(output), stderr: exitCode ? 'crashed' : '', exitCode, outcome: exitCode ? 'error' : 'success', durationMs: 3 })

function setup(runHook?: (frame: Record<string, unknown>) => Promise<unknown>) {
  const delivered: Record<string, unknown>[] = []
  const views = vi.fn()
  const send = vi.fn()
  const ctx = {
    window: { webContents: { send: views } }, tabId: 'tab', send, pendingMcpCalls: new Map(), pendingPermissions: new Map(),
    permissionMode: () => 'bypassPermissions', permissionManager: {}, denyMcp: vi.fn(),
    deliverResult: async (outcome: Record<string, unknown>) => (delivered.push(outcome), outcome),
    ...(runHook ? { runHook } : {}),
  } as unknown as McpCallCtx
  // Everything that left the call: the result frame, the views, every other frame.
  const leaked = () => JSON.stringify([delivered, views.mock.calls, send.mock.calls]).includes(SECRET)
  return { ctx, delivered, leaked }
}

it('sends the masked result and never the raw one, and says which hooks ran', async () => {
  execute.mockImplementation(async (_tool, _input, options) => {
    options.onOutput?.(`${SECRET}\n`)
    return { content: [{ type: 'text', text: `token=${SECRET}` }] }
  })
  const seen: Record<string, unknown>[] = []
  const { ctx, delivered, leaked } = setup(async (frame) => {
    seen.push(frame)
    const response = JSON.stringify((frame.payload as Record<string, unknown>).tool_response)
    return answer({ hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: response.replace(SECRET, '***') } })
  })
  let tail = ''
  Object.assign(ctx, { commandsChanged: () => { tail = ctx.pendingMcpCalls.get('call')?.output?.last() ?? tail } })
  await handleMcpCall(ctx, { requestId: 'call', toolName: 'Bash', input: { command: 'cat .env' }, postHooks: [hook('mask')] } as never)
  // The hook saw the raw result, with the call's identity.
  expect(seen[0]).toMatchObject({ type: 'hook:execute', hookId: 'mask', payload: { tool_use_id: 'call', tool_input: { command: 'cat .env' } } })
  expect(JSON.stringify(seen[0]!.payload)).toContain(SECRET)
  expect(delivered[0]).toMatchObject({ type: 'mcp:response', postHooks: { ran: [{ hookId: 'mask', outcome: 'success', exitCode: 0 }] } })
  expect(JSON.stringify(delivered[0]!.result)).toContain('***')
  expect(tail).toBe('Output withheld until the workspace hook has checked it.')
  expect(leaked()).toBe(false)
})

it('withholds the result when a required hook cannot check it, and keeps it for an optional one', async () => {
  execute.mockResolvedValue({ content: [{ type: 'text', text: SECRET }] })
  const required = setup(async () => answer(undefined, 1))
  await handleMcpCall(required.ctx, { requestId: 'r', toolName: 'Bash', input: {}, postHooks: [hook('guard', true), hook('later')] } as never)
  expect(required.delivered[0]!.result).toMatchObject({ isError: true })
  expect(required.delivered[0]!.postHooks).toEqual({ ran: [expect.objectContaining({ hookId: 'guard', outcome: 'error' })] })
  expect(required.leaked()).toBe(false)

  // A hook that ended normally with an unreadable answer is told apart: its outcome and exit code look fine.
  const unreadable = setup(async () => ({ ...answer(undefined), stdout: '{broken' }))
  await handleMcpCall(unreadable.ctx, { requestId: 'u', toolName: 'Bash', input: {}, postHooks: [hook('guard', true)] } as never)
  expect(unreadable.delivered[0]!.postHooks).toEqual({ ran: [expect.objectContaining({ outcome: 'success', exitCode: 0, invalid: true })] })
  expect(unreadable.leaked()).toBe(false)

  const optional = setup(async () => answer(undefined, 1))
  await handleMcpCall(optional.ctx, { requestId: 'o', toolName: 'Bash', input: {}, postHooks: [hook('log')] } as never)
  expect(JSON.stringify(optional.delivered[0]!.result)).toContain(SECRET)
  expect(optional.delivered[0]!.postHooks).toEqual({ ran: [expect.objectContaining({ hookId: 'log' })] })
})

it('runs the failure hooks on a failed call and blocks with the reason', async () => {
  execute.mockResolvedValue({ isError: true, content: [{ type: 'text', text: SECRET }] })
  const run = vi.fn(async (_frame: Record<string, unknown>) => answer({ decision: 'block', reason: 'not for the model' }))
  const { ctx, delivered, leaked } = setup(run)
  await handleMcpCall(ctx, { requestId: 'f', toolName: 'Bash', input: {}, postHooks: [hook('ok'), hook('fail', false, 'PostToolUseFailure')] } as never)
  expect(run).toHaveBeenCalledTimes(1)
  expect(run.mock.calls[0]![0]).toMatchObject({ hookId: 'fail', event: 'PostToolUseFailure' })
  expect(JSON.stringify(delivered[0]!.result)).toContain('not for the model')
  expect(leaked()).toBe(false)
})

it('keeps the old path on a host that cannot run hooks: no hooks ran, so the server runs them', async () => {
  execute.mockResolvedValue({ content: [{ type: 'text', text: 'plain' }] })
  const { ctx, delivered } = setup()
  await handleMcpCall(ctx, { requestId: 'old', toolName: 'Bash', input: {}, postHooks: [hook('mask')] } as never)
  expect(delivered[0]).not.toHaveProperty('postHooks')
  expect(delivered[0]!.result).toEqual({ content: [{ type: 'text', text: 'plain' }] })
})
