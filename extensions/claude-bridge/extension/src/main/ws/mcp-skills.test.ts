import { expect, it, vi } from 'vitest'
import { cancelMcpCall, handleMcpCall, type McpCallCtx } from './mcp-call-ctx.test-support'
import { PermissionManager } from '@kamin/bridge-host/main/mcp/permission-manager'

vi.mock('vscode', () => ({}))

const request = { requestId: 'catalog', toolName: 'ListWorkspaceSkills', input: {}, serverSkillCatalog: true }

function setup() {
  const permissionManager = new PermissionManager()
  const deliverResult = vi.fn(async (value: unknown) => value)
  const denyMcp = vi.fn()
  const ctx = {
    window: { webContents: { send: vi.fn() } }, tabId: 'test',
    pendingMcpCalls: new Map(), pendingPermissions: new Map(), permissionManager,
    permissionMode: () => 'default', deliverResult, denyMcp,
  } as unknown as McpCallCtx
  return { ctx, deliverResult, denyMcp, permissionManager }
}

it('reports a publication interrupted by a conversation change instead of dropping the call', async () => {
  const { ctx, deliverResult } = setup()
  await handleMcpCall(ctx, request, async () => {
    expect(ctx.pendingMcpCalls.has(request.requestId)).toBe(true)
    throw new Error('conversation changed')
  })
  expect(deliverResult).toHaveBeenCalledWith(expect.objectContaining({
    requestId: request.requestId, result: expect.objectContaining({ isError: true }),
  }))
  expect(ctx.pendingMcpCalls.size).toBe(0)
})

it('asks for permission before any publication and supports cancellation during it', async () => {
  const { ctx, permissionManager, denyMcp } = setup()
  permissionManager.setSessionPermission(request.toolName, 'deny')
  const publish = vi.fn(async () => {})
  await handleMcpCall(ctx, request, publish)
  expect(publish).not.toHaveBeenCalled()
  expect(denyMcp).toHaveBeenCalledWith(request.requestId, 'Permission denied by policy')
  const next = setup()
  await handleMcpCall(next.ctx, request, async () => cancelMcpCall(next.ctx, request.requestId))
  expect(next.denyMcp).toHaveBeenCalledWith(request.requestId, 'Permission request cancelled')
  expect(next.deliverResult).not.toHaveBeenCalled()
})
