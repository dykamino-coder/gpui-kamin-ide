import './fake-connection.test-support'
import { k, session, startWith } from './fake-program.test-support'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BridgeHost } from './bridge-host'
// The KaminIDE session strip is the one list of chats: a chat opened from the
// chat view itself (createTab, a resumed saved conversation) gets its session
// there, and becomes the active one when it is the chat on screen.
vi.mock('@kaminide/host-compat', async () => ({ ipcMain: new (await import('node:events')).EventEmitter() }))
import * as kaminide from 'kaminide'
import { ipcMain } from '@kaminide/host-compat'
import { activateSessionForTab } from '@kamin/bridge-host/session-activation'
import { TabManager } from '@kamin/bridge-host/main/tab-manager'
import { SessionsBridge } from './sessions-bridge'
const cfg = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }
let bridge: SessionsBridge
let current: TabManager
const bridgeHooks = () => current.hooks
const configListeners = new Set<unknown>()
const onDidChange = (listener: unknown) => { configListeners.add(listener); return () => configListeners.delete(listener) }
function host() {
  const tm = new TabManager({ isDestroyed: () => false, webContents: { send: vi.fn() } } as any)
  current = tm
  const h = { getTabManager: () => tm, getConfigStore: () => ({ onDidChange, get: () => cfg, getDefaultEngine: () => 'claude' }) }
  bridge = new SessionsBridge(h as unknown as BridgeHost, vi.fn())
  bridge.install()
  return tm
}
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}
beforeEach(() => {
  startWith(session('native-a', 'A', 1))
  vi.mocked(kaminide.sessions.setActiveSession).mockClear()
})
afterEach(() => bridge.dispose())
it('coalesces native status broadcasts and gives hooks precedence over spinner noise', async () => {
  const id = host().getActiveTabId()!
  const update = vi.mocked(kaminide.sessions.updateSession)
  update.mockClear()
  bridgeHooks().onStatus!(id, 'connected')
  bridgeHooks().onActivity!(id, true, true)
  bridgeHooks().onActivity!(id, false, false)
  await settle()
  expect(update).toHaveBeenCalledExactlyOnceWith('native-a', {
    metadata: { bridgeWorking: true, bridgeStatus: 'connected' },
  })
  bridgeHooks().onStatus!(id, 'connected')
  bridgeHooks().onActivity!(id, true, true)
  await settle()
  expect(update).toHaveBeenCalledTimes(1)
})
it('forgets closed tab indicators, ignores late hooks and publishes to a new owner', async () => {
  const id = host().getActiveTabId()!
  bridgeHooks().onStatus!(id, 'connected')
  bridgeHooks().onActivity!(id, true, true)
  await settle()
  bridge.noteTabClosed(id)
  bridgeHooks().onActivity!(id, false, true)
  const update = vi.mocked(kaminide.sessions.updateSession)
  ;(bridge as any).bind('native-b', id)
  update.mockClear()
  bridgeHooks().onStatus!(id, 'connected')
  bridgeHooks().onActivity!(id, true, false)
  await settle()
  expect(update).toHaveBeenCalledExactlyOnceWith('native-b', {
    metadata: { bridgeWorking: true, bridgeStatus: 'connected' },
  })
})
it('detaches native listeners and drops queued adoptions on disposal', async () => {
  const previous = bridgeHooks().onSessionTitle
  const tm = host()
  const id = tm.getActiveTabId()!
  tm.createTab({ ...cfg })
  bridge.dispose()
  await settle()
  expect(k.created).toBe(0)
  expect(activateSessionForTab(id)).toBe(false)
  expect(configListeners.size).toBe(0)
  expect(ipcMain.listenerCount('agent:new-session')).toBe(0)
  expect(bridgeHooks().onSessionTitle).toBe(previous)
  expect(tm.onTabCreated).toBeNull()
  expect(tm.onTabClosing).toBeNull()
})
it('clears working state on close even if a pending idle update never ran', async () => {
  const id = host().getActiveTabId()!
  bridgeHooks().onStatus!(id, 'connected')
  bridgeHooks().onActivity!(id, true, true)
  await settle()
  expect(k.active.metadata.bridgeWorking).toBe(true)
  bridgeHooks().onActivity!(id, false, true)
  bridge.noteTabClosed(id)
  await settle()
  expect(k.active.metadata).toMatchObject({ bridgeWorking: false, bridgeStatus: 'disconnected' })
})
it('retries an unchanged indicator after a rejected native update', async () => {
  const id = host().getActiveTabId()!
  const update = vi.mocked(kaminide.sessions.updateSession)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    update.mockRejectedValueOnce(new Error('busy'))
    bridgeHooks().onStatus!(id, 'connected')
    await settle()
    bridgeHooks().onStatus!(id, 'connected')
    await settle()
    expect(k.active.metadata.bridgeStatus).toBe('connected')
  } finally { warn.mockRestore() }
})
it('a chat created in the chat view gets its KaminIDE session and becomes the active one', async () => {
  const tm = host()
  const a = tm.getActiveTabId()!
  const created = tm.createTab({ ...cfg, cwd: '/work' })
  await settle()
  const owner = k.sessions.find((s) => s.id !== 'native-a')
  expect(owner, 'the strip shows the new chat').toMatchObject({ projectId: 'work' })
  expect(k.active.id, 'the strip highlights the chat on screen').toBe(owner.id)
  expect(tm.getActiveTabId()).toBe(created)
  expect(tm.listTabs().map((t) => t.id).sort()).toEqual([a, created].sort())
  // Switching back in the strip shows the first chat again, not a third one.
  kaminide.sessions.setActiveSession('native-a')
  expect(tm.getActiveTabId()).toBe(a)
  expect(tm.size).toBe(2)
})
it.each([false, true])('binds only the created session with a crossing selection: %s', async (crossing) => {
  const tm = host()
  if (crossing) k.sessions.push({ id: 'native-b', name: 'B', projectId: 'none', open: true, lastOpened: 0, createdAt: 0,
    metadata: { bridge: { conversationId: 'conversation-b' } } })
  k.activateOnCreate = true
  const create = vi.mocked(kaminide.sessions.createSession)
  const original = create.getMockImplementation()!
  create.mockImplementationOnce((opts) => {
    if (crossing) kaminide.sessions.setActiveSession('native-b')
    return original(opts)
  })
  const created = tm.createTab({ ...cfg })
  await settle()
  expect(tm.getActiveTabId()).toBe(created)
  expect(tm.size).toBe(2)
  if (!crossing) return expect(k.sessions).toHaveLength(2)
  kaminide.sessions.setActiveSession('native-b')
  expect(tm.getActiveTabId()).not.toBe(created)
  expect(tm.getTab(tm.getActiveTabId()!)?.conversationId).toBe('conversation-b')
  kaminide.sessions.setActiveSession('native-1')
  expect(tm.size).toBe(3)
  expect(k.sessions).toHaveLength(3)
  expect(tm.getActiveTabId()).toBe(created)
})
it('a resumed conversation that a session already shows is bound to that session', async () => {
  k.sessions.push({ id: 'native-b', name: 'B', projectId: 'none', open: true, lastOpened: 0, createdAt: 0,
    metadata: { bridge: { conversationId: 'conversation-b' } } })
  const tm = host()
  const resumed = tm.resumeSession({ ...cfg, conversationId: 'conversation-b' })!
  await settle()
  expect(k.sessions).toHaveLength(2)
  expect(k.active.id).toBe('native-b')
  expect(tm.getActiveTabId()).toBe(resumed)
})

// Live 1.0.165: a conversation resumed from the chat view while its session's
// row was bound to a tab that had moved on got a second row; the next start
// keeps one row per conversation and dropped the newer chat with its tab.
// One conversation has one row: the chat that holds it gets that row, and the
// tab that moved on gets a row of its own.
it('a resumed conversation never gets a second row, even when its row is bound to a tab that moved on', async () => {
  k.sessions = [{ id: 'native-b', name: 'B', projectId: 'none', open: true, lastOpened: 1, createdAt: 0,
    metadata: { bridge: { conversationId: 'conversation-b' } } }]
  k.active = k.sessions[0]
  const tm = host()
  const moved = tm.getActiveTabId()!
  tm.getTab(moved)!.conversationId = 'conversation-c'
  const resumed = tm.resumeSession({ ...cfg, conversationId: 'conversation-b' })!
  await new Promise((resolve) => setImmediate(resolve))
  const rows = (conversation: string) =>
    k.sessions.filter((s) => s.metadata?.bridge?.conversationId === conversation).map((s) => s.id)
  expect(rows('conversation-b')).toEqual(['native-b'])
  expect(rows('conversation-c')).toHaveLength(1)
  expect(k.active.id).toBe('native-b')
  expect(tm.getActiveTabId()).toBe(resumed)
  // Each row opens its own chat.
  kaminide.sessions.setActiveSession(rows('conversation-c')[0]!)
  expect(tm.getActiveTabId()).toBe(moved)
  kaminide.sessions.setActiveSession('native-b')
  expect(tm.getActiveTabId()).toBe(resumed)
})

it('a chat opened in the background joins the strip without taking the highlight', async () => {
  const tm = host()
  tm.createTab({ ...cfg }, { background: true })
  await settle()
  expect(k.sessions).toHaveLength(2)
  expect(k.active.id).toBe('native-a')
})
