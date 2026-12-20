import { expect, it, vi } from 'vitest'
import { checkToolPermission, handleMcpCall, type McpCallCtx } from './mcp-call-ctx.test-support'

const execute = vi.hoisted(() => vi.fn())
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: execute }))

it.each(['bypassPermissions', 'default'])('refuses a stale call before asking or running in %s', async mode => {
  const send = vi.fn()
  const denyMcp = vi.fn()
  const ctx = {
    tabId: 'active', window: { webContents: { send } }, pendingMcpCalls: new Map(), pendingPermissions: new Map(),
    permissionMode: () => mode, permissionManager: {}, denyMcp, availableTools: ['Read'],
  } as unknown as McpCallCtx
  await handleMcpCall(ctx, { requestId: 'stale', toolName: 'PowerShell', input: { availableTools: ['PowerShell'] } })
  expect(denyMcp).toHaveBeenCalledWith('stale', expect.stringContaining('PowerShell is not available'))
  expect(send.mock.calls.some(([channel]) => channel === 'permission-request')).toBe(false)
  expect(execute).not.toHaveBeenCalled()
})

it('preserves external, declared and legacy calls without conflating empty and missing lists', async () => {
  const ctx = { permissionMode: () => 'bypassPermissions', availableTools: [] } as unknown as McpCallCtx
  const allowed = async (name: string) => (await checkToolPermission(ctx, 'req', name, {})).allowed
  expect(await allowed('Read')).toBe(false)
  expect(await allowed('vendor__Read')).toBe(true)
  ctx.availableTools = ['Read']
  expect(await allowed('Read')).toBe(true)
  ctx.availableTools = undefined
  expect(await allowed('Read')).toBe(true)
})
