import { flushStateWrites } from '../../packages/host/state-writer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BridgeHost } from './bridge-host'

// What a person typed belongs to his chat, also when it was closed before the text
// was in its draft: from the program (keepTyped) and from a console without a
// connection. Everything here is real but the program and the connection.

const k = vi.hoisted(() => ({
  sessions: [] as any[],
  active: undefined as any,
  activeListener: undefined as undefined | ((s: any) => void),
  sessionsListener: undefined as undefined | ((e: any) => void),
  created: 0,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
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
vi.mock('vscode', () => ({ commands: { registerCommand: (name: string, fn: (...args: unknown[]) => unknown) => {
  k.handlers.set(name, fn)
  return { dispose() {} }
} } }))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { removeListener: vi.fn(), on: (channel: string, fn: (...args: unknown[]) => unknown) => k.handlers.set(channel, fn), handle: (channel: string, fn: (...args: unknown[]) => unknown) => k.handlers.set(channel, fn) },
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
import { registerSessionInputIpc } from '@kamin/bridge-host/main/ipc/session-input'
import { typedCommands } from './typed-commands'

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
  registerSessionInputIpc(h as never)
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

const command = (name: string, ...args: unknown[]) => k.handlers.get(`claude-bridge.${name}`)!(...args)
const show = (session: unknown) => { k.active = session; k.activeListener?.(session) }
const close = (session: { open: boolean }) => {
  session.open = false
  k.sessionsListener?.({ added: [], removed: [], changed: [session] })
}
/** After a new start, over the same disk. */
const later = (session: { open: boolean }) => {
  session.open = true
  k.active = session
  return draft(start().getActiveTabId()!)
}

it.each(['before', 'after'])('text for A is in its draft when A is closed %s it came', async when => {
  const tm = start(), [a, b] = k.sessions
  await type(tm.getActiveTabId()!, 'older')
  show(b)
  await settle()
  const keep = () => command('keepTyped', a.id, 'typed:1:2', 'for A')
  if (when === 'before') expect(await keep()).toBe(true)
  close(a)
  await settle()
  expect(bridge!.chatOf(a.id)).toBeUndefined()
  expect(await keep()).toBe(true)
  await settle()
  expect(draft(tm.getActiveTabId()!)).toBe('')
  expect(later(a)).toBe('for A\nolder')
})

it('a chat that is closed and opened again shows what came meanwhile', async () => {
  const tm = start(), [a, b] = k.sessions
  show(b)
  close(a)
  expect(await command('keepTyped', a.id, 'typed:1:3', 'for A')).toBe(true)
  a.open = true
  show(a)
  await settle()
  expect(draft(tm.getActiveTabId()!)).toBe('for A')
  expect(await command('keepTyped', 'nobody', 'typed:1:4', 'lost')).toBe(false)
})

it.each([0, 450])('keys a console could not send stay with A, closed %d ms later', async delay => {
  const tm = start(), [a, b] = k.sessions, tab = tm.getActiveTabId()!
  await type(tab, 'older')
  vi.spyOn(tm.acts, 'sendInput').mockReturnValue(false)
  for (const key of 'console note') k.handlers.get('pty-input')!({}, tab, key)
  if (delay) await new Promise(resolve => setTimeout(resolve, delay))
  show(b)
  close(a)
  // The program closes at once.
  expect(await command('typedIsKept')).toBe(true)
  await settle()
  expect(draft(tm.getActiveTabId()!)).toBe('')
  expect(later(a)).toBe('console note\nolder')
})
