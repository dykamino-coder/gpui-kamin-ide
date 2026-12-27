import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { handleMcpCall } from '@kamin/bridge-client/host/mcp-pipeline'
import { McpResultOutbox } from '@kamin/bridge-client/session/mcp-results'
import { readFile, writeFile } from '@kamin/bridge-host/main/mcp/tools/file-system'
let dir: string, file: string
type Host = Parameters<typeof handleMcpCall>[0]
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recheck2484-'))
  file = path.join(dir, 'SKILL.md')
  await fs.writeFile(file, 'new local v2')
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})
function host(deliver: Host['deliverResult']) {
  return {
    tabId: 'tab',
    conversationId: 'main',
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
      executor: async () => (name: string, args: Record<string, unknown>, opts: Parameters<typeof readFile>[1]) =>
        name === 'Read' ? readFile(args, opts) : writeFile(args, opts),
    },
    deliverResult: deliver,
    reportDeliveryFailure: vi.fn(),
  } as unknown as Host
}
function offer(name: string, caller: string, input: Record<string, unknown>) {
  return { requestId: name, toolName: name, input, fileOwner: caller }
}
async function write(caller: string) {
  let failed = true
  const ctx = host(async (o) => {
    failed = o.type !== 'mcp:response' || !!(o.result as { isError?: boolean }).isError
    return o
  })
  await handleMcpCall(ctx, offer('Write', caller, { file_path: file, content: 'old overwrite' }))
  return [failed, await fs.readFile(file, 'utf8')]
}
it.each([false, true])('read acknowledged by gateway = %s', async (accepted) => {
  const outbox = new McpResultOutbox<Parameters<Host['deliverResult']>[0]>((frame) => {
    const msg = JSON.parse(frame)
    queueMicrotask(() => outbox.acknowledge('s', msg.requestId, accepted))
    return true
  })
  outbox.attach('s')
  try {
    const ctx = host((o) => outbox.deliver('s', o))
    await handleMcpCall(ctx, offer('Read', 'one', { file_path: file }))
    expect(ctx.reportDeliveryFailure).toHaveBeenCalledTimes(accepted ? 0 : 1)
    expect(await write('one')).toEqual(accepted ? [false, 'old overwrite'] : [true, 'new local v2'])
  } finally {
    outbox.dispose()
  }
})
it.each(['one', 'two'])('published component is not a Read of live source by %s', async (caller) => {
  const ctx = host(async (o) => o)
  await handleMcpCall(ctx, { requestId: 'r', toolName: 'Read', input: { file_path: file }, authorizeComponent: true })
  expect(await write(caller)).toEqual([true, 'new local v2'])
})
