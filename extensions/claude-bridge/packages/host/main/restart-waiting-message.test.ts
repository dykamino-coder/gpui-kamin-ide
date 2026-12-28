import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('./mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('./mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('./sync/sync-client', () => ({
  syncUserData: vi.fn(async () => ({ ok: true })), syncProjectData: vi.fn(async () => ({ ok: true })),
  resetSyncTimers: vi.fn(), refreshComponents: vi.fn(async () => {}),
}))
import { messageLedgers } from '../message-ledgers'
import type { ConnectionConfig } from '../shared/types'
import { Server } from './restarted-server.test-support'
import { initBridgeState } from './bridge-state'
import { TabManager } from './tab-manager'

// A message written while the server is away belongs to its chat, on screen or
// not: the chat connects for it when the server is back.

let tabs: TabManager, server: Server
const root = mkdtempSync(path.join(tmpdir(), 'restart-waiting-'))
afterEach(async () => { tabs.closeAllTabs(); await server.stop(); rmSync(root, { recursive: true, force: true }) })

it('connects a chat off screen that holds an unsent message, and leaves the others asleep', async () => {
  initBridgeState(root)
  server = await Server.start()
  const config = { serverUrl: `http://127.0.0.1:${server.port}`, token: 'synthetic' }
  // As in the application: what the tabs tell the pages also reaches the ledger.
  let ledger: ReturnType<typeof messageLedgers>['submissions'] | undefined
  const send = (channel: string, ...args: unknown[]) => { ledger?.observe({ kind: 'event', channel, args } as never) }
  tabs = new TabManager({ isDestroyed: () => false, webContents: { send } } as never)
  const { submissions } = messageLedgers({ config: () => config as never, tabs, root, broadcast: send })
  ledger = submissions
  const chats = ['idle', 'writes', 'shown']
  for (const conversationId of chats)
    tabs.resumeSession({ ...config, cwd: '/synthetic', conversationId } as ConnectionConfig & { conversationId: string })
  const info = (id: string) => tabs.listTabs().find(tab => tab.conversationId === id)!
  const up = (id: string) => info(id).status === 'connected' && !!info(id).sessionId
  await expect.poll(() => chats.every(up), { timeout: 10_000 }).toBe(true)

  const { port } = server
  await server.stop()
  await expect.poll(() => chats.some(up)).toBe(false)
  expect(await submissions.submitMessage(info('writes').id, 'written offline', 'message-1')).toBe(true)
  server = await Server.start(port)

  await expect.poll(() => server.sent, { timeout: 15_000 }).toEqual([['writes', 'written offline']])
  await expect.poll(() => up('shown') && !!info('idle').dormant, { timeout: 15_000 }).toBe(true)
  expect(server.started.sort()).toEqual(['shown', 'writes'])
}, 40_000)
