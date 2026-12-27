import { expect, it, vi } from 'vitest'
import { handleMcpCall } from '@kamin/bridge-client/host/mcp-pipeline'
import type { McpCallCtx } from '@kamin/bridge-client/host/mcp-pipeline-types'

async function read(tabId: string, conversationId: string, mask = false) {
  const commit = vi.fn()
  const execute = vi.fn(async (_name, _input, tools) => {
    tools.afterRead(commit)
    return { content: [{ type: 'text', text: 'raw' }] }
  })
  const ctx = {
    tabId,
    conversationId,
    window: { webContents: { send: vi.fn() } },
    pendingMcpCalls: new Map(),
    pendingPermissions: new Map(),
    permissionMode: () => 'bypassPermissions',
    permissionManager: {},
    tools: {
      diagnostic: vi.fn(),
      catalogRelay: () => false,
      denyRule: () => undefined,
      unavailable: () => undefined,
      executor: async () => execute,
      outputTail: () => ({ push: vi.fn(), last: () => '' }),
    },
    deliverResult: vi.fn(async (outcome: unknown) => outcome),
    runHook: async () => ({
      outcome: 'success',
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: 'context' } }),
    }),
  } as unknown as McpCallCtx
  const postHooks = mask ? [{ event: 'PostToolUse', hookId: 'post', payload: {}, command: 'mask' } as never] : []
  await handleMcpCall(ctx, { requestId: 'r', toolName: 'Read', input: { file_path: 'file' }, postHooks })
  return { owner: execute.mock.calls[0]![2].fileOwner, commit }
}

it('uses tab and conversation when an older server supplies no owner', async () => {
  const { owner } = await read('a', 'one')
  expect(owner).toBeTruthy()
  expect((await read('a', 'one')).owner).toBe(owner)
  expect((await read('b', 'one')).owner).not.toBe(owner)
  expect((await read('a', 'two')).owner).not.toBe(owner)
})
it('commits a successful read when a post hook adds context', async () => {
  expect((await read('a', 'one', true)).commit).toHaveBeenCalledOnce()
})
