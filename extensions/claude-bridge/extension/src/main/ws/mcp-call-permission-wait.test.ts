import { afterEach, expect, it, vi } from 'vitest'
import { handleMcpCall, type McpCallCtx } from './mcp-call-ctx.test-support'
import { PermissionManager } from '@kamin/bridge-host/main/mcp/permission-manager'
import { commandSnapshot } from '@kamin/bridge-client/host/tab-command-events'

const execute = vi.hoisted(() => vi.fn())
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: execute }))

afterEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
})

// The turn's worked time leaves out a tool's wait for the person's
// permission. The tool's result carries it in its MCP `_meta`, which the CLI
// keeps on the result row of its transcript (stand 11.12).

function context(mode: string) {
  const delivered: any[] = []
  const pendingPermissions: McpCallCtx['pendingPermissions'] = new Map()
  const ctx = {
    window: { webContents: { send: vi.fn() } }, tabId: 'tab', pendingMcpCalls: new Map(), pendingPermissions,
    permissionMode: () => mode, permissionManager: new PermissionManager(), denyMcp: vi.fn(),
    deliverResult: async (outcome: any) => (delivered.push(outcome), outcome),
  } as unknown as McpCallCtx
  return { ctx, delivered, pendingPermissions }
}

it("a call that waited on the person's card reports the wait with its result", async () => {
  vi.useFakeTimers({ toFake: ['performance'] })
  execute.mockResolvedValue({ content: [{ type: 'text', text: 'done' }], _meta: { kept: 1 } })
  const { ctx, delivered, pendingPermissions } = context('default')
  const call = handleMcpCall(ctx, { requestId: 'asked', toolName: 'Bash', input: { command: 'echo hi' } })
  await vi.waitFor(() => expect(pendingPermissions.has('asked')).toBe(true))
  vi.advanceTimersByTime(42_000)
  pendingPermissions.get('asked')!('allow_once')
  await call
  expect(delivered[0].result).toEqual({
    content: [{ type: 'text', text: 'done' }],
    _meta: { kept: 1, 'bridge/userWaitMs': expect.any(Number) },
  })
  // vi.waitFor's polling moves the faked clock by a few ms as well.
  expect(delivered[0].result._meta['bridge/userWaitMs']).toBeGreaterThanOrEqual(42_000)
  expect(delivered[0].result._meta['bridge/userWaitMs']).toBeLessThan(42_500)
})

it('a call no one was asked about reports no wait', async () => {
  const result = { content: [{ type: 'text', text: 'done' }] }
  execute.mockResolvedValue(result)
  const { ctx, delivered } = context('bypassPermissions')
  await handleMcpCall(ctx, { requestId: 'free', toolName: 'Bash', input: { command: 'echo hi' } })
  expect(delivered[0].result).toEqual(result)
})

it('the running-commands report names the call as waiting only while its card is open', async () => {
  let finish = (_: unknown) => {}
  execute.mockReturnValue(new Promise(resolve => { finish = resolve }))
  const { ctx, pendingPermissions } = context('default')
  const reports: unknown[] = []
  Object.assign(ctx, { commandsChanged: () => queueMicrotask(() =>
    reports.push(commandSnapshot(ctx.pendingMcpCalls, undefined, [], pendingPermissions).calls)) })
  const call = handleMcpCall(ctx, { requestId: 'asked', toolName: 'Bash', input: { command: 'echo hi' } })
  await vi.waitFor(() => expect(reports.at(-1)).toEqual([{ id: 'asked', output: '', waiting: true }]))
  pendingPermissions.get('asked')!('allow_once')
  await vi.waitFor(() => expect(execute).toHaveBeenCalled())
  expect(reports.at(-1)).toEqual([{ id: 'asked', output: '' }])
  finish({ content: [] })
  await call
  expect(reports.at(-1)).toEqual([])
})
it('a background task allowed after its first deadline still has its whole time to run', async () => {
  vi.useFakeTimers({ toFake: ['performance'] })
  execute.mockResolvedValue({ content: [] })
  const { ctx, pendingPermissions } = context('default')
  const taskDeadlineMs = Date.now() + 30 * 60_000
  const call = handleMcpCall(ctx, { requestId: 'task', toolName: 'Bash', input: { command: 'make' }, taskOwner: 'owner', taskDeadlineMs })
  await vi.waitFor(() => expect(pendingPermissions.has('task')).toBe(true))
  vi.advanceTimersByTime(60 * 60_000)
  pendingPermissions.get('task')!('allow_once')
  await call
  const given = execute.mock.calls[0]!.find((arg: any) => arg?.taskDeadlineMs !== undefined).taskDeadlineMs
  expect(given).toBeGreaterThanOrEqual(taskDeadlineMs + 60 * 60_000)
  expect(given).toBeLessThan(taskDeadlineMs + 60 * 60_000 + 500)
})