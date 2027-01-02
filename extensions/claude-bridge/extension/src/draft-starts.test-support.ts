import './fake-connection.test-support'
import { session, startWith } from './fake-program.test-support'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { registerDraftsIPC, type NativeDrafts } from '@kamin/bridge-host/main/ipc/drafts'
import { TabManager } from '@kamin/bridge-host/main/tab-manager'
import { flushStateWrites } from '../../packages/host/state-writer'
import type { BridgeHost } from './bridge-host'
import { SessionsBridge } from './sessions-bridge'

// Drafts on a real disk through several starts of the program. Everything is
// real but the program and the connection.

/** Commands of the extension and channels of the host, by name. */
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
export { handlers }
type Handler = (...args: unknown[]) => unknown
vi.mock('vscode', () => ({
  commands: { registerCommand: (name: string, run: Handler) => {
    handlers.set(name, run)
    return { dispose() {} }
  } },
}))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: {
    removeListener: vi.fn(),
    emit: (channel: string, ...args: unknown[]) => handlers.get(channel)?.(...args),
    on: (channel: string, run: Handler) => handlers.set(channel, run),
    handle: (channel: string, run: Handler) => handlers.set(channel, run),
  },
}))

export const cfg = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }
export let dir: string
export let bridge: SessionsBridge | undefined

/** Another computer: nothing is saved yet. */
export function emptyDisk(): void {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-drafts-'))
}

/** One start of the program over the same disk: tabs, drafts and the sessions bridge.
 *  `beforeChats` runs while no tab is bound to its chat yet. */
export function startProgram(
  { published = vi.fn(), beforeChats }: { published?: (...args: any[]) => void; beforeChats?: (drafts: NativeDrafts) => void } = {},
) {
  bridge?.dispose()
  const tm = new TabManager({ isDestroyed: () => false, webContents: { send: vi.fn() } } as any)
  const drafts = registerDraftsIPC({
    storageDir: () => dir,
    config: () => cfg,
    published,
    tabIds: () => tm.listTabs().map((tab) => tab.id),
  })
  beforeChats?.(drafts)
  tm.onTabClosing = () => queueMicrotask(() => drafts.prune())
  const host = {
    getTabManager: () => tm,
    getConfigStore: () => ({ onDidChange: () => () => {}, get: () => cfg, getDefaultEngine: () => 'claude' }),
    getDrafts: () => drafts,
    waitingChats: () => [],
  } as unknown as BridgeHost
  bridge = new SessionsBridge(host, vi.fn())
  bridge.install()
  return { tm, drafts, host, bridge }
}

export const draft = (tab: string) => (handlers.get('workspace:draft:get')!({}, tab) as { value: { text: string } }).value.text
export async function type(tab: string, text: string): Promise<void> {
  const { revision } = await handlers.get('workspace:draft:get')!({}, tab) as { revision: number }
  expect(await handlers.get('workspace:draft:update')!({}, tab, revision, { text, attachments: [] })).toMatchObject({ accepted: true })
}
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve()
  await flushStateWrites()
}

beforeEach(() => {
  emptyDisk()
  startWith(session('native-a', 'A', 2), session('native-b', 'B', 1))
  handlers.clear()
})
afterEach(async () => {
  await flushStateWrites()
  bridge?.dispose()
  bridge = undefined
  fs.rmSync(dir, { recursive: true, force: true })
})
