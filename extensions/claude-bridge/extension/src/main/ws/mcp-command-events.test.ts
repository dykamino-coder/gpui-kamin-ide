import { expect, it, vi } from 'vitest'
import { handleMcpCall, type McpCallCtx } from './mcp-call-pipeline'

const execute = vi.hoisted(() => vi.fn())
vi.mock('../mcp/executor', () => ({ executeTool: execute }))

it('notifies Commands when execution is admitted, produces output and is acknowledged', async () => {
  const pending = new Map()
  const snapshots: unknown[] = []
  let acknowledge!: () => void
  let delivered!: () => void
  const delivery = new Promise<void>(resolve => { delivered = resolve })
  execute.mockImplementation(async (_name, _input, context) => {
    context.onOutput('first\n')
    context.onOutput('second\n')
    return 'result'
  })
  const ctx = {
    window: { webContents: { send: vi.fn() } }, tabId: 'tab',
    pendingMcpCalls: pending, pendingPermissions: new Map(),
    permissionMode: () => 'bypassPermissions', permissionManager: {},
    commandsChanged: () => snapshots.push([...pending].map(([id, call]) => ({ id, output: call.output?.last() ?? '' }))),
    deliverResult: async (outcome: unknown) => {
      delivered()
      await new Promise<void>(resolve => { acknowledge = resolve })
      return outcome
    },
  } as unknown as McpCallCtx
  const running = handleMcpCall(ctx, { requestId: 'r', toolName: 'Bash', input: {} })
  await delivery
  const beforeAck = snapshots.slice()
  acknowledge()
  await running
  expect(beforeAck).toEqual([
    [{ id: 'r', output: '' }],
    [{ id: 'r', output: 'first\n' }],
    [{ id: 'r', output: 'first\nsecond\n' }],
  ])
  expect(snapshots.at(-1)).toEqual([])
  expect(snapshots).toHaveLength(4)
})
