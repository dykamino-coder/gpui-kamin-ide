import { typedCommands } from './typed-commands'
import { flushStateWrites } from '../../packages/host/state-writer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BridgeHost } from './bridge-host'

// A draft belongs to its chat, not to the tab that showed it. KaminIDE gives
// every tab a new id at each start, so a draft filed under the tab id was gone
// after a restart although the chat (its session in the strip) came back.

const k = vi.hoisted(() => ({
  sessions: [] as any[],
  active: undefined as any,
  activeListener: undefined as undefined | ((s: any) => void),
  sessionsListener: undefined as undefined | ((e: any) => void),
  created: 0,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}))
vi.mock('vscode', () => ({
  commands: { registerCommand: (name: string, run: (...args: unknown[]) => unknown) => {
    k.handlers.set(name, run)
    return { dispose() {} }
  } },
}))
vi.mock('kaminide', () => {
  const sessions = {
    get active() {
      return k.active
    },
    get all() {
      return k.sessions
    },
    projects: [{ id: 'none', folderPath: null }],
    updateSession: vi.fn(async (id: string, patch: { metadata?: Record<string, unknown> }) => {
      const s = k.sessions.find((x) => x.id === id)
      if (s) Object.assign(s, { metadata: { ...s.metadata, ...patch.metadata } })
      return s
    }),
    setActiveSession: vi.fn((id: string) => {
      k.active = k.sessions.find((x) => x.id === id)
      k.activeListener?.(k.active)
    }),
    createSession: vi.fn(async () => {
      const s = { id: `native-${++k.created}`, name: 'New', projectId: 'none', open: true, lastOpened: 0, metadata: {} }
      k.sessions.push(s)
      return s
    }),
    onDidChangeActiveSession: (fn: (s: any) => void) => {
      k.activeListener = fn
      return { dispose() {} }
    },
    onDidChangeSessions: (fn: (e: any) => void) => {
      k.sessionsListener = fn
      return { dispose() {} }
    },
  }
  return { sessions }
})
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { removeListener: vi.fn(), on: vi.fn(), handle: (channel: string, fn: (...args: unknown[]) => unknown) => k.handlers.set(channel, fn) },
}))
vi.mock('@kamin/bridge-host/main/ws/kaminide-tab', () => ({
  ConnectionManager: class {
    constructor(private config: { engine?: string }) {}
    connect = vi.fn()
    disconnect = vi.fn()
    dispose = vi.fn()
    setRendererMuted = vi.fn()
    getState = () => ({ status: 'disconnected', authority: 'synthetic', revision: 1 })
    getExtendedState = () => ({ status: 'disconnected' })
    getWorkspacePermission = () => 'bypassPermissions' as const
    getPermissionSelection = () => undefined
    getEngine = () => this.config.engine ?? 'claude'
    replayJsonlToRenderer = vi.fn()
  },
}))
vi.mock('@kamin/bridge-host/main/sync/sync-client', () => ({ syncUserData: vi.fn(), syncProjectData: vi.fn(), resetSyncTimers: vi.fn() }))
import { TabManager } from '@kamin/bridge-host/main/tab-manager'
import { SessionsBridge } from './sessions-bridge'
import { registerDraftsIPC } from '@kamin/bridge-host/main/ipc/drafts'

const cfg = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }
let dir: string
let bridge: SessionsBridge | undefined
/** One KaminIDE start: a fresh tab manager, drafts host and sessions bridge over the same disk. */
function start() {
  bridge?.dispose()
  const tm = new TabManager({ isDestroyed: () => false, webContents: { send: vi.fn() } } as any)
  const drafts = registerDraftsIPC({
    storageDir: () => dir,
    config: () => cfg,
    published: vi.fn(),
    tabIds: () => tm.listTabs().map((tab) => tab.id),
  })
  tm.onTabClosing = () => queueMicrotask(() => drafts.prune())
  const h = {
    getTabManager: () => tm,
    getConfigStore: () => ({ onDidChange: () => () => {}, get: () => cfg, getDefaultEngine: () => 'claude' }),
    getDrafts: () => drafts,
  }
  bridge = new SessionsBridge(h as unknown as BridgeHost, vi.fn())
  bridge.install()
  typedCommands(h as unknown as BridgeHost, bridge)
  return tm
}
const draft = (tab: string) => (k.handlers.get('workspace:draft:get')!({}, tab) as { value: { text: string } }).value.text
async function type(tab: string, text: string) {
  const { revision } = k.handlers.get('workspace:draft:get')!({}, tab) as { revision: number }
  expect(await k.handlers.get('workspace:draft:update')!({}, tab, revision, { text, attachments: [] })).toMatchObject({ accepted: true })
}
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
  await flushStateWrites()
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-drafts-'))
  k.sessions = [
    { id: 'native-a', name: 'A', projectId: 'none', open: true, lastOpened: 2, metadata: {} },
    { id: 'native-b', name: 'B', projectId: 'none', open: true, lastOpened: 1, metadata: {} },
  ]
  k.active = k.sessions[0]
  k.created = 0
  k.handlers.clear()
})
afterEach(async () => {
  await flushStateWrites()
  bridge?.dispose()
  bridge = undefined
  fs.rmSync(dir, { recursive: true, force: true })
})

it('a draft comes back with its chat after KaminIDE starts again, although the tab id is new', async () => {
  const before = start().getActiveTabId()!
  await type(before, 'half a thought')
  const tm = start()
  const after = tm.getActiveTabId()!
  expect(after).not.toBe(before)
  expect(draft(after)).toBe('half a thought')
})

it('a draft typed before the chat had its session moves with it, and survives the next start', async () => {
  const tm = start()
  const created = tm.createTab({ ...cfg })
  await type(created, 'typed at once')
  await settle()
  const owner = k.sessions.find((s) => !['native-a', 'native-b'].includes(s.id))!
  expect(draft(created)).toBe('typed at once')
  k.active = owner
  expect(draft(start().getActiveTabId()!)).toBe('typed at once')
})

it('closing a tab keeps the draft of a chat still in the strip; deleting the chat drops it', async () => {
  let tm = start()
  await type(tm.getActiveTabId()!, 'kept')
  k.active = k.sessions[1]
  k.activeListener?.(k.active)
  await type(tm.getActiveTabId()!, 'other chat')
  // The first chat's tab closes; its session stays in the strip.
  const first = tm.listTabs().find((tab) => draft(tab.id) === 'kept')!.id
  tm.closeTab(first)
  await settle()
  k.active = k.sessions[0]
  tm = start()
  expect(draft(tm.getActiveTabId()!)).toBe('kept')
  // The chat is deleted: its draft goes with it.
  const removed = k.sessions.splice(0, 1)
  k.sessionsListener?.({ added: [], removed, changed: [] })
  await settle()
  k.sessions.unshift({ ...removed[0], metadata: {} })
  k.active = k.sessions[0]
  expect(draft(start().getActiveTabId()!)).toBe('')
})

it('deleting a project never switches to another chat being deleted', async () => {
  const tm = start()
  k.active = k.sessions[1]
  k.activeListener?.(k.active)
  await settle()
  expect(tm.listTabs()).toHaveLength(2)
  const switched = vi.spyOn(tm, 'switchTab')
  k.active = undefined
  k.sessionsListener?.({ added: [], removed: k.sessions.splice(0).reverse(), changed: [] })
  expect(switched).not.toHaveBeenCalled()
  expect(tm.getActiveTabId()).toBeNull()
  expect(tm.listTabs()).toHaveLength(0)
})

it('ends working and idle sessions once and retains both drafts without switching through the batch', async () => {
  const tm = start()
  const ids = [tm.getActiveTabId()!]
  await type(ids[0], 'first draft')
  k.active = k.sessions[1]
  k.activeListener?.(k.active)
  ids.push(tm.getActiveTabId()!)
  await type(ids[1], 'second draft')
  await settle()
  const clients = ids.map(id => tm.getTab(id)!.connection)
  const switched = vi.spyOn(tm, 'switchTab')
  k.sessions[1].metadata = { bridgeWorking: true, bridgeAsks: true }
  for (const row of k.sessions) row.open = false
  k.active = undefined
  k.sessionsListener?.({ added: [], removed: [], changed: [...k.sessions].reverse() })
  expect(switched).not.toHaveBeenCalled()
  expect(tm.getActiveTabId()).toBeNull()
  expect(tm.listTabs()).toHaveLength(0)
  for (const client of clients) {
    expect(client.dispose).toHaveBeenCalledExactlyOnceWith({ endSession: true })
  }
  await settle()
  for (const [i, row] of k.sessions.entries()) {
    row.open = true
    k.active = row
    k.activeListener?.(row)
    expect(draft(tm.getActiveTabId()!)).toBe(i ? 'second draft' : 'first draft')
  }
})

it('returns late letters once to a closed session without opening a tab', async () => {
  const tm = start()
  const row = k.sessions[0]
  row.open = false
  k.active = k.sessions[1]
  k.sessionsListener?.({ added: [], removed: [], changed: [row] })
  k.activeListener?.(k.active)
  const keep = k.handlers.get('claude-bridge.keepTyped')!
  expect(await keep(row.id, 'receipt-1', 'my sentence')).toBe(true)
  expect(await keep(row.id, 'receipt-1', 'my sentence')).toBe(true)
  expect(await keep('deleted', 'receipt-2', 'other words', 'recipient')).toBe('missing')
  await settle()
  expect(tm.listTabs()).toHaveLength(1)
  expect(draft(tm.getActiveTabId()!)).toBe('')
  row.open = true
  k.active = row
  k.activeListener?.(row)
  await settle()
  expect(draft(tm.getActiveTabId()!)).toBe('my sentence')
})
