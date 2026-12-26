// A tool that asks the person itself (ManageBridgeExtension) gets its card in
// every permission mode, and a chat that only reads refuses it without one.
import { afterEach, expect, it, vi } from 'vitest'
import type { ExtensionReview } from '@kamin/bridge-contracts/extension-review'
import { PermissionManager } from '@kamin/bridge-host/main/mcp/permission-manager'
import { cancelMcpCall, handleMcpCall, type McpCallCtx } from './mcp-call-ctx.test-support'

const execute = vi.hoisted(() => vi.fn())
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: execute }))
afterEach(() => vi.clearAllMocks())

const review: ExtensionReview = { action: 'install', kind: 'plugin', id: 'plugin/lint@shop', name: 'lint', runs: [] }
const TOOL = 'ManageBridgeExtension'

function chat(start: string) {
  let mode = start
  const outcomes: unknown[] = []
  execute.mockImplementation(async (_name, _input, { askPerson }) => {
    outcomes.push(await askPerson(review))
    return { content: [{ type: 'text', text: 'done' }] }
  })
  const send = vi.fn(), denyMcp = vi.fn(), delivered: any[] = []
  const pendingPermissions: McpCallCtx['pendingPermissions'] = new Map()
  const ctx = {
    window: { webContents: { send } }, tabId: 'tab', pendingMcpCalls: new Map(), pendingPermissions, permissionMode: () => mode,
    permissionManager: new PermissionManager(), denyMcp, deliverResult: async (outcome: any) => (delivered.push(outcome), outcome),
  } as unknown as McpCallCtx
  const cards = () => send.mock.calls.filter(([channel]) => channel === 'permission-request').map(([, , card]) => card)
  const call = (requestId: string) => handleMcpCall(ctx, { requestId, toolName: TOOL, input: { action: 'install' } })
  return { ctx, cards, call, denyMcp, outcomes, delivered, pendingPermissions, change: (next: string) => { mode = next } }
}

it.each(['bypassPermissions', 'dontAsk', 'acceptEdits', 'default'])('%s: every change has its card, also after "always"', async (mode) => {
  const { ctx, cards, call, outcomes, delivered, pendingPermissions } = chat(mode)
  ctx.permissionManager.setSessionPermission(TOOL, 'allow')
  for (const [id, decision] of [['a', 'always'], ['b', 'allow_session'], ['c', 'deny']] as const) {
    const done = call(id)
    await vi.waitFor(() => expect(pendingPermissions.has(id)).toBe(true))
    pendingPermissions.get(id)!(decision)
    await done
  }
  expect(cards()).toEqual(['a', 'b', 'c'].map((requestId) => ({ requestId, toolName: TOOL, input: { action: 'install' }, category: 'extension', askedAt: expect.any(Number), review })))
  expect(outcomes).toEqual([{ allowed: true }, { allowed: true }, { allowed: false, reason: 'User denied permission' }])
  expect(delivered).toHaveLength(3)
})

it('refuses in a chat that only reads, with the reason and without a card', async () => {
  const { cards, call, denyMcp } = chat('readOnly')
  await call('a')
  expect(denyMcp).toHaveBeenCalledWith('a', expect.stringContaining('Plan or read-only mode'))
  expect(cards()).toEqual([])
  expect(execute).not.toHaveBeenCalled()
})

it('a chat that turned read-only while the card was open changes nothing', async () => {
  const { call, change, outcomes, pendingPermissions } = chat('bypassPermissions')
  const done = call('a')
  await vi.waitFor(() => expect(pendingPermissions.has('a')).toBe(true))
  change('readOnly')
  pendingPermissions.get('a')!('allow_once')
  await done
  expect(outcomes).toEqual([{ allowed: false, reason: expect.stringContaining('read-only') }])
})

it.each(['cancelled', 'disconnected'] as const)('a card whose chat is %s allows nothing', async (how) => {
  const { ctx, call, outcomes, pendingPermissions } = chat('bypassPermissions')
  const done = call('a')
  await vi.waitFor(() => expect(pendingPermissions.has('a')).toBe(true))
  if (how === 'cancelled') cancelMcpCall(ctx, 'a')
  else pendingPermissions.get('a')!('disconnected')
  await done
  expect(outcomes).toEqual([{ allowed: false, reason: expect.stringContaining('cancelled') }])
})

it('the time the card was open counts as a wait for the person', async () => {
  const { call, delivered, pendingPermissions } = chat('bypassPermissions')
  const done = call('a')
  await vi.waitFor(() => expect(pendingPermissions.has('a')).toBe(true))
  await new Promise((resolve) => setTimeout(resolve, 60))
  pendingPermissions.get('a')!('allow_once')
  await done
  expect(delivered[0].result._meta['bridge/userWaitMs']).toBeGreaterThanOrEqual(50)
  expect(delivered[0].timing.permissionWaitMs).toBeGreaterThanOrEqual(50)
  expect(delivered[0].timing.toolMs).toBeLessThan(40)
})
