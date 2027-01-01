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
  /** The console of the chats takes text; else it is a log. */
  writes: true,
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
  ipcMain: { removeListener: vi.fn(), emit: (channel: string, ...args: unknown[]) => k.handlers.get(channel)?.(...args), on: (channel: string, fn: (...args: unknown[]) => unknown) => k.handlers.set(channel, fn), handle: (channel: string, fn: (...args: unknown[]) => unknown) => k.handlers.set(channel, fn) },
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
    consoleTakesText = () => k.writes
    replayJsonlToRenderer = vi.fn()
  },
}))
vi.mock('@kamin/bridge-host/main/sync/sync-client', () => ({ syncUserData: vi.fn(), syncProjectData: vi.fn(), resetSyncTimers: vi.fn() }))
import { TabManager } from '@kamin/bridge-host/main/tab-manager'
import { SessionsBridge } from './sessions-bridge'
import { registerDraftsIPC } from '@kamin/bridge-host/main/ipc/drafts'
import { registerSessionInputIpc } from '@kamin/bridge-host/main/ipc/session-input'
import { reportDisplayedTab } from '@kamin/bridge-host/displayed-tab'
import { PageHost } from '@kamin/bridge-host/page-host'
import { testPage } from '../../packages/host/bridge-host.test-support'
import { typedCommands } from './typed-commands'

const cfg = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }
let dir: string
let bridge: SessionsBridge | undefined
let pages: PageHost
/** The disk has the message a chat sent before; `false`: it goes no further. */
let filed: (go: boolean) => void
const published = vi.fn()
/** One KaminIDE start: a fresh tab manager, drafts host and sessions bridge over the same disk. */
function start() {
  bridge?.dispose()
  const tm = new TabManager({ isDestroyed: () => false, webContents: { send: vi.fn() } } as any)
  const drafts = registerDraftsIPC({
    storageDir: () => dir,
    config: () => cfg,
    published,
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
  pages = new PageHost(() => tm)
  Object.assign(pages, { drafts, submissions: { observe: vi.fn(), accept: ({ channel }: { channel: string }) =>
    channel !== 'pty-submit-text' || new Promise<boolean>(resolve => { filed = resolve }) } })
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
  k.writes = true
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

it('the program hears which chat is shown only once the page shows it', async () => {
  const tm = start(), b = k.sessions[1], heard = vi.fn()
  const shown = () => { const { tabId, seq, generation } = tm.activeSwitch(); reportDisplayedTab(tabId!, seq, generation) }
  shown()
  show(b)
  const answer = Promise.resolve(command('showsSession', b.id, 'tab')).then(heard)
  await settle()
  expect(heard).not.toHaveBeenCalled()
  shown()
  await answer
  expect(heard).toHaveBeenCalledWith(bridge!.chatOf(b.id))
  expect(await command('showsSession', b.id)).toBe(true)
})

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
  expect(await command('keepTyped', 'nobody', 'typed:1:4', 'lost', 'recipient')).toBe('missing')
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

it('what is typed in a console that is only a log is in the draft of its chat', async () => {
  const tm = start(), tab = tm.getActiveTabId()!
  const sent = vi.spyOn(tm.acts, 'sendInput').mockReturnValue(true)
  k.writes = false
  k.handlers.get('pty-input')!({}, tab, 'for the chat')
  k.handlers.get('pty-input')!({}, tab, '\x03')
  expect(sent.mock.calls).toEqual([[tab, '\x03']])
  expect(await command('typedIsKept')).toBe(true)
  expect(draft(tab)).toBe('for the chat')
})

/** The page that shows all chats, or the one of A alone. */
function page(only: boolean) {
  const { view, say } = testPage()
  pages.attach(view as never, 'chat', only ? { one: { chat: () => bridge!.chatOf('native-a') } } : undefined)
  return (channel: string, ...args: unknown[]) => { void say({ kind: 'send', channel, args }) }
}

it.each([
  [false, false], [false, true], [true, false], [true, true],
])('keys that wait stay with A when it is closed (its own page: %s, opened again: %s)', async (only, again) => {
  const tm = start(), [a, b] = k.sessions, tab = tm.getActiveTabId()!, send = page(only)
  await type(tab, 'older')
  const terminal = vi.spyOn(tm.acts, 'sendInput')
  send('pty-submit-text', tab, 'a message', 'id-1')
  for (const key of 'last') send('pty-input', tab, key)
  expect(terminal).not.toHaveBeenCalled()
  expect(await command('typedIsKept')).toBe(false)
  show(b)
  close(a)
  if (again) {
    a.open = true
    show(a)
  }
  await settle()
  filed(false)
  await vi.waitFor(async () => expect(await command('typedIsKept')).toBe(true))
  expect(terminal.mock.results.every(({ value }) => value === false)).toBe(true)
  // Whoever shows A now hears of it.
  expect(published.mock.lastCall![0]).toEqual(again ? tm.getActiveTabId() : expect.stringMatching(/^session-/))
  if (!again) expect(draft(tm.getActiveTabId()!)).toBe('')
  expect(later(a)).toBe('last\nolder')
})

it.each([false, true])('keys that come after A was closed find it (its own page: %s)', async only => {
  const tm = start(), [a, b] = k.sessions, tab = tm.getActiveTabId()!, send = page(only)
  show(b)
  close(a)
  await settle()
  for (const key of 'last') send('pty-input', tab, key)
  expect(await command('typedIsKept')).toBe(true)
  expect(draft(tm.getActiveTabId()!)).toBe('')
  expect(later(a)).toBe('last')
})

/** Two rows of the strip that name one conversation; A has its tab. */
function twins() {
  for (const row of k.sessions) row.metadata = { bridge: { conversationId: 'shared', engine: 'claude' } }
  const tm = start(), [a, b] = k.sessions
  return { tm, a, b, tab: tm.getActiveTabId()! }
}
/** `later`, once the draft has come with its tab. */
const brought = async (session: { open: boolean }) => {
  session.open = true
  k.active = session
  const tab = start().getActiveTabId()!
  await settle()
  return draft(tab)
}

it('the draft of a conversation goes with its tab to the other row that names it, and back', async () => {
  const { tm, a, b, tab } = twins()
  await type(tab, 'typed in A')
  show(b)
  // The pages know the tab, not the row: what they hold is still the draft.
  expect(bridge!.chatOf(b.id)).toBe(tab)
  await settle()
  expect(draft(tab)).toBe('typed in A')
  await type(tab, 'typed in A and B')
  show(a)
  await settle()
  expect(tm.listTabs()).toHaveLength(1)
  expect(draft(tab)).toBe('typed in A and B')
  // B holds the tab and is closed: A opens the conversation with its draft.
  show(b)
  await settle()
  close(b)
  await settle()
  expect(await brought(a)).toBe('typed in A and B')
})

it.each(['', 'typed in A'])('a draft the other row had from before is shown and kept (in A: "%s")', async typed => {
  const { b, tab } = twins()
  if (typed) await type(tab, typed)
  expect(await command('keepTyped', b.id, 'typed:2:1', 'from before')).toBe(true)
  published.mockClear()
  show(b)
  await settle()
  const both = ['from before', typed].filter(Boolean).join('\n')
  expect(draft(tab)).toBe(both)
  // The page has the draft of A under the same tab: it hears of the other one.
  expect(published.mock.lastCall).toMatchObject([tab, { value: { text: both } }])
  expect(later(b)).toBe(both)
})

it('late keys of the page of A are in the draft of the conversation, and not sent', async () => {
  const { tm, a, b, tab } = twins(), send = page(true)
  await type(tab, 'older')
  const terminal = vi.spyOn(tm.acts, 'sendInput').mockReturnValue(true)
  show(b)
  for (const key of 'last') send('pty-input', tab, key)
  await vi.waitFor(async () => expect(await command('typedIsKept')).toBe(true))
  expect(terminal).not.toHaveBeenCalled()
  expect(draft(tab)).toBe('last\nolder')
  expect(await brought(a)).toBe('last\nolder')
})

it('a row of another conversation keeps its own draft', async () => {
  const { a, b, tab } = twins()
  b.metadata = { bridge: { conversationId: 'other', engine: 'claude' } }
  await type(tab, 'for A')
  show(b)
  await settle()
  expect(draft(bridge!.chatOf(b.id)!)).toBe('')
  expect(draft(bridge!.chatOf(a.id)!)).toBe('for A')
})
