import { afterEach, expect, it, vi } from 'vitest'
import { cancelMcpCall, handleMcpCall, type McpCallCtx } from './mcp-call-ctx.test-support'
import { PermissionManager } from '@kamin/bridge-host/main/mcp/permission-manager'

const execute = vi.hoisted(() => vi.fn(async () => ({ content: [] })))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: execute }))
afterEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
})

function setup(mode = 'default', rule: 'allow' | 'ask' | 'deny' = 'ask', confirmed = false) {
  const send = vi.fn()
  const publish = vi.fn()
  const permissions = new PermissionManager()
  if (rule !== 'ask') permissions.setSessionPermission('Bash', rule)
  const ctx = {
    window: { webContents: { send: publish } }, tabId: 'tab', send,
    pendingMcpCalls: new Map(), pendingPermissions: new Map(),
    permissionMode: () => mode, permissionManager: permissions, denyMcp: vi.fn(),
    deliverResult: async (outcome: unknown) => outcome,
  } as unknown as McpCallCtx
  const call = handleMcpCall(ctx, {
    requestId: 'req', toolName: 'Bash', input: { command: 'echo ok' }, permissionHook: true, confirmed,
  })
  const finish = ctx.pendingMcpCalls.get('req')?.finishPermissionHook
  return { call, ctx, finish, send, publish }
}

it('runs only before an actual ask and never substitutes a successful hook for consent', async () => {
  const { call, ctx, finish, send } = setup()
  expect(send).toHaveBeenCalledWith({ type: 'mcp:permission-check', requestId: 'req' })
  expect(ctx.pendingPermissions.size).toBe(0)
  finish!(true)
  expect(ctx.pendingPermissions.size).toBe(1)
  expect(execute).not.toHaveBeenCalled()
  ctx.pendingPermissions.get('req')!('allow_once')
  await call
  expect(execute).toHaveBeenCalledTimes(1)
})

// The person already allowed this call on the card of the hook that asked (server asked-calls.ts).
it.each([
  ['default', 'ask', true],
  ['bypassPermissions', 'ask', true],
  ['readOnly', 'ask', false],
  ['dontAsk', 'ask', false],
  ['default', 'deny', false],
] as const)('a confirmed call opens no second card and still obeys the policy: %s/%s', async (mode, rule, allowed) => {
  const { call, ctx, finish, publish } = setup(mode, rule, true)
  finish?.(true)
  await call
  expect(ctx.pendingPermissions.size).toBe(0)
  expect(publish.mock.calls.some(args => args[0] === 'permission-request')).toBe(false)
  expect(execute).toHaveBeenCalledTimes(allowed ? 1 : 0)
})

it.each(['veto', 'cancel', 'deny-rule', 'timeout'])('cannot reopen the permission after %s', async outcome => {
  vi.useFakeTimers()
  const { call, ctx, finish, publish } = setup()
  if (outcome === 'veto') finish!(false, 'blocked')
  if (outcome === 'cancel') cancelMcpCall(ctx, 'req')
  if (outcome === 'timeout') vi.advanceTimersByTime(15_001)
  if (outcome === 'deny-rule') ctx.permissionManager.setSessionPermission('Bash', 'deny')
  finish!(true)
  await call
  expect(ctx.denyMcp).toHaveBeenCalledTimes(1)
  expect(ctx.pendingPermissions.size).toBe(0)
  expect(ctx.pendingMcpCalls.get('req')?.finishPermissionHook).toBeUndefined()
  expect(publish.mock.calls.some(args => args[0] === 'permission-request')).toBe(false)
  expect(execute).not.toHaveBeenCalled()
})

it.each([
  ['bypassPermissions', 'ask', true],
  ['readOnly', 'ask', false],
  ['dontAsk', 'ask', false],
  ['default', 'deny', false],
  ['default', 'allow', true],
] as const)('no hook or extra message for %s/%s', async (mode, rule, allowed) => {
  const { call, send } = setup(mode, rule)
  await call
  expect(send).not.toHaveBeenCalled()
  expect(execute).toHaveBeenCalledTimes(allowed ? 1 : 0)
})
