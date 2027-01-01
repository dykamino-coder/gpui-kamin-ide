import { describe, expect, it, vi } from 'vitest'

// tab:create writes the new tab's server URL and token into the global config.
// A partial config must be refused before anything changes: `createTab({})`
// used to erase the stored token, and every later new chat failed silently.

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => ipc.handlers.set(channel, fn),
    on: (channel: string, fn: (...args: unknown[]) => unknown) => ipc.handlers.set(channel, fn),
  },
}))
vi.mock('../ws/kaminide-tab', () => ({ ConnectionManager: class {} }))
vi.mock('../../session-activation', () => ({ activateSessionForTab: vi.fn() }))
vi.mock('../../displayed-tab', () => ({ reportDisplayedTab: vi.fn(), forgetDisplayedTab: vi.fn() }))

import { registerSessionsIPC, tabConfigProblem } from './sessions'

function setup(ready = true) {
  let stored = { serverUrl: 'ws://127.0.0.1:3462', token: 'stored-token' }
  const configStore = {
    get: () => stored,
    getLayout: () => ({ engineModelNames: { codex: [{ model: 'gpt-6.3-astra', id: 'astra', displayName: 'GPT-6.3 Astra' }] } }),
    set: vi.fn((next: typeof stored) => { stored = next }),
    getDefaultEngine: () => 'claude',
    getSavedSessions: () => [],
  }
  const connection = {
    changeClaudePermissionMode: vi.fn(), selectPermissionMode: vi.fn(), changeCodexCollaboration: vi.fn(), getSessionId: () => 'live',
    requestEngineModels: vi.fn(() => false),
  }
  const openTab = { conversationId: 'conv-1' }, otherTab = { conversationId: 'conv-2' }
  const tabs = {
    createTab: vi.fn(() => 'tab-1'), resumeSession: vi.fn(() => 'tab-2'), getActiveTabId: () => 'active', activeSwitch: () => ({ tabId: 'active', seq: 7, generation: 3 }), getConnection: vi.fn(() => connection),
    listTabs: () => [{ id: 'tab-open' }, { id: 'tab-other' }],
    getTab: (id: string) => id === 'tab-open' ? openTab : otherTab,
    disconnectTab: vi.fn(),
    closeTab: vi.fn(),
    disconnectAll: vi.fn(),
    acts: { isDrawn: (id: string) => id === 'active', changeModel: vi.fn(), requestEngineModels: vi.fn() },
    getFirstConnection: () => null,
  }
  const forgetDeliverySessions = vi.fn()
  registerSessionsIPC({
    recover: vi.fn(),
    configStore: configStore as never,
    getTabManager: () => ready ? tabs as never : null,
    getMainWindow: () => null,
    getUserCwd: () => null,
    forgetDeliverySessions,
  })
  const create = (config: unknown) => ipc.handlers.get('tab:create')!({}, config)
  const call = (channel: string, config: unknown) => ipc.handlers.get(channel)!({}, config)
  return { create, call, configStore, tabs, connection, forgetDeliverySessions, stored: () => stored }
}

// A dormant chat (restored, not attached) has no socket: what its model menu
// asked for used to be dropped, and the menu said "Loading…" for good.
describe('the model menu of a chat without a socket', () => {
  it('includes saved model names with the first tab snapshot', () => {
    const { call, configStore } = setup()
    configStore.set({ token: '', serverUrl: '' })
    expect(call('view:start', undefined)).toMatchObject({ layout: configStore.getLayout() })
  })

  it('numbers the active tab of a start reply like the switch that showed it', () => {
    const { call } = setup()
    expect(call('view:start', undefined)).toMatchObject({ activeTabId: 'active', activeSwitch: { seq: 7, generation: 3 } })
  })

  it('names the chats with a turn under way in a start reply', () => {
    const { call, tabs, connection } = setup()
    tabs.getConnection.mockImplementation(((id: string) => ({ ...connection, turnOpen: id === 'tab-other' })) as never)
    expect(call('view:start', undefined)).toMatchObject({ working: ['tab-other'] })
  })

  it('hands the model list request to the tab manager, which routes it', () => {
    const { tabs, connection } = setup()
    ipc.handlers.get('engine:models')!({}, 'dormant', 'codex', true)
    ipc.handlers.get('engine:models')!({}, 'dormant', 'Not an engine', true)
    expect(tabs.acts.requestEngineModels).toHaveBeenCalledExactlyOnceWith('dormant', 'codex', true)
    expect(connection.requestEngineModels).not.toHaveBeenCalled()
  })

  it('does not wake a chat for malformed selections', () => {
    const { tabs } = setup()
    const change = ipc.handlers.get('change-model')!
    change({}, 'dormant', 'opus', 'wrong engine')
    change({}, 'dormant', 'bad id', 'claude')
    change({}, 'dormant', 'opus')
    expect(tabs.acts.changeModel).toHaveBeenCalledExactlyOnceWith('dormant', 'opus', undefined, undefined)
  })

  it('hands a model or engine pick to the tab manager, which wakes the chat', () => {
    const { tabs } = setup()
    ipc.handlers.get('change-model')!({}, 'dormant', 'gpt-6.2-sol', 'codex', 'turn-1')
    expect(tabs.acts.changeModel).toHaveBeenCalledExactlyOnceWith('dormant', 'gpt-6.2-sol', 'codex', 'turn-1')
  })
})

it('disconnect ends every session and then resets their delivery state', () => {
  const { call, tabs, forgetDeliverySessions } = setup()
  call('disconnect', undefined)
  expect(tabs.disconnectAll).toHaveBeenCalledTimes(1)
  expect(forgetDeliverySessions).toHaveBeenCalledTimes(1)
  expect(tabs.disconnectAll.mock.invocationCallOrder[0]).toBeLessThan(forgetDeliverySessions.mock.invocationCallOrder[0])
})

it.each(['tab:create', 'session:resume', 'connect'])('%s keeps the tab connection to the tab, never saving it', async channel => {
  const { call, configStore, stored } = setup()
  const saved = stored()
  const open = (patch = {}) => call(channel, { ...saved, conversationId: 'c1', ...patch })
  await open()
  await open({ token: 'other' })
  await open({ serverUrl: 'ws://another' })
  expect(configStore.set).not.toHaveBeenCalled()
  expect(stored()).toEqual(saved)
})

it.each(['tab:create', 'session:resume'])('%s validates the tab id before changing accounts', async channel => {
  const { call, configStore } = setup()
  const config = { serverUrl: 'ws://another', token: 'other', tabId: '../bad', conversationId: 'c1' }
  await expect(async () => call(channel, config)).rejects.toThrow(/tabId is malformed/)
  expect(configStore.set).not.toHaveBeenCalled()
})

it.each([undefined, ' ', 2])('rejects invalid conversation id %j before saving', async conversationId => {
  const { call, configStore, tabs } = setup()
  await expect(call('session:resume', { token: 'other', serverUrl: 'ws://another', conversationId }))
    .rejects.toThrow(/conversationId/)
  expect(configStore.set).not.toHaveBeenCalled()
  expect(tabs.resumeSession).not.toHaveBeenCalled()
})

it.each(['tab:create', 'session:resume'])('%s reports an unavailable manager without replacing settings', async channel => {
  const { call, configStore } = setup(false)
  const config = { serverUrl: 'ws://another', token: 'other', conversationId: 'c1' }
  await expect(async () => call(channel, config)).rejects.toThrow(/Tab manager is not ready/)
  expect(configStore.set).not.toHaveBeenCalled()
})

describe('tab:create', () => {
  it.each([
    [{}, 'serverUrl is required'],
    [{ serverUrl: 'ws://127.0.0.1:3462' }, 'token is required'],
    [{ token: 'stored-token', serverUrl: '  ' }, 'serverUrl is required'],
    [undefined, 'a connection config is required'],
  ])('refuses %j without touching the stored config', (config, problem) => {
    const { create, configStore, tabs, stored } = setup()
    expect(() => create(config)).toThrow(`tab:create: ${problem}`)
    expect(configStore.set).not.toHaveBeenCalled()
    expect(tabs.createTab).not.toHaveBeenCalled()
    expect(stored()).toEqual({ serverUrl: 'ws://127.0.0.1:3462', token: 'stored-token' })
  })

  it('opens a tab with a complete config and keeps the saved one', () => {
    const { create, tabs, stored } = setup()
    expect(create({ serverUrl: 'ws://bridge:3456', token: 'new-token', cwd: '' })).toBe('tab-1')
    expect(tabs.createTab).toHaveBeenCalledWith(expect.objectContaining({ serverUrl: 'ws://bridge:3456', token: 'new-token' }), {})
    expect(stored()).toEqual({ serverUrl: 'ws://127.0.0.1:3462', token: 'stored-token' })
  })

  it('names the missing field', () => {
    expect(tabConfigProblem({ serverUrl: 'ws://x', token: 't' })).toBeNull()
    expect(tabConfigProblem({ serverUrl: 'ws://x', token: '' })).toBe('token is required')
  })
})

it('ignores all permission menu actions delivered after another tab becomes active', () => {
  const { tabs } = setup()
  for (const [channel, args] of [
    ['change-permission-mode', ['ask', 'live']],
    ['claude:change-permission-mode', ['live', 'plan']],
    ['codex:change-collaboration', ['live', 'default']],
  ] as const) {
    ipc.handlers.get(channel)!({}, 'previous', ...args)
    expect(tabs.getConnection).not.toHaveBeenCalled()
  }
  ipc.handlers.get('change-permission-mode')!({}, 'active', 'ask', 'old')
  const conn = tabs.getConnection()
  expect(conn.selectPermissionMode).not.toHaveBeenCalled()
  ipc.handlers.get('change-permission-mode')!({}, 'active', 'ask', 'live')
  expect(conn.selectPermissionMode).toHaveBeenLastCalledWith('ask', undefined)
  // The Bridge tools menu forwards its Bridge-only scope.
  ipc.handlers.get('change-permission-mode')!({}, 'active', 'ask', 'live', true)
  expect(conn.selectPermissionMode).toHaveBeenLastCalledWith('ask', true)
})

// The same rule for every channel that stores the connection of a new tab: a
// resume without the server URL and token erased both, and the tab stayed
// "connecting" forever (2026-12-08).
describe('session:resume and the legacy connect', () => {
  const kept = { serverUrl: 'ws://127.0.0.1:3462', token: 'stored-token' }

  it.each([
    [{ conversationId: 'c1', cwd: 'C:\\w' }, 'serverUrl is required'],
    [{ conversationId: 'c1', serverUrl: 'ws://127.0.0.1:3462' }, 'token is required'],
  ])('resume refuses %j without touching the stored config', async (config, problem) => {
    const { call, configStore, tabs, stored } = setup()
    await expect(call('session:resume', config)).rejects.toThrow(`session:resume: ${problem}`)
    expect(configStore.set).not.toHaveBeenCalled()
    expect(tabs.resumeSession).not.toHaveBeenCalled()
    expect(stored()).toEqual(kept)
  })

  it('resume with a complete config opens the conversation and keeps the saved one', async () => {
    const { call, tabs, stored } = setup()
    await expect(call('session:resume', { serverUrl: 'ws://bridge:3456', token: 'new-token', conversationId: 'c1' })).resolves.toBe('tab-2')
    expect(tabs.resumeSession).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'c1', token: 'new-token' }), { toRead: true })
    expect(stored()).toEqual({ serverUrl: 'ws://127.0.0.1:3462', token: 'stored-token' })
  })

  it('a partial legacy connect changes nothing', () => {
    const { call, configStore, tabs, stored } = setup()
    call('connect', { cwd: 'C:\\w' })
    expect(configStore.set).not.toHaveBeenCalled()
    expect(tabs.createTab).not.toHaveBeenCalled()
    expect(stored()).toEqual(kept)
  })
})

describe('session:delete-data (the browser sidebar delete)', () => {
  it('deletes by the stored token with no chat connected and returns the server outcome', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ ok: true }))
    vi.stubGlobal('fetch', fetch)
    try {
      const { call, tabs } = setup()
      expect(await call('session:delete-data', 'conv-1')).toEqual({ ok: true })
      // Its own open chat is ended first; another conversation's is left alone.
      expect(tabs.closeTab).toHaveBeenCalledExactlyOnceWith('tab-open')
      // A confirmed deletion also drops the conversation's statistics, by the same token.
      const sent = (init?: RequestInit) => [init?.method, (init?.headers as Record<string, string> | undefined)?.Authorization]
      expect(fetch.mock.calls.map(([url, init]) => [url, ...sent(init)])).toEqual([
        ['http://127.0.0.1:3462/api/conversations/conv-1', 'DELETE', 'Bearer stored-token'],
        ['http://127.0.0.1:3462/api/dashboard/sessions/conv-1?rmFile=1', 'DELETE', 'Bearer stored-token'],
      ])
      fetch.mockResolvedValueOnce(
        Response.json({ error: 'Cannot delete an active session — close it first' }, { status: 409 }),
      )
      expect(await call('session:delete-data', 'conv-1')).toEqual({
        ok: false,
        error: 'Cannot delete an active session — close it first',
      })
      expect(tabs.disconnectTab.mock.calls).toEqual([['tab-open', 'delete'], ['tab-open', 'delete']])
      expect(tabs.closeTab).toHaveBeenCalledTimes(1)
      const pending = call('session:delete-data', 'conv-1')
      tabs.getTab('tab-open').conversationId = 'replacement'
      expect(await pending).toEqual({ ok: true })
      expect(tabs.closeTab).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

// Stand 11.12: Manual picked in the menu of a dormant restored chat changed
// nothing. The menu sends the chat's session id, none for a dormant chat, and
// the page's IPC carries that missing id as null, not undefined.
it('applies a permission mode picked on a chat that has no session yet', () => {
  const { tabs, connection } = setup()
  const dormant = { ...connection, getSessionId: () => undefined }
  tabs.getConnection.mockReturnValue(dormant as never)
  ipc.handlers.get('change-permission-mode')!({}, 'active', 'ask', null)
  expect(dormant.selectPermissionMode).toHaveBeenLastCalledWith('ask', undefined)
  // A choice made for an earlier session is still not applied to a new one.
  dormant.selectPermissionMode.mockClear()
  ipc.handlers.get('change-permission-mode')!({}, 'active', 'ask', 'old')
  expect(dormant.selectPermissionMode).not.toHaveBeenCalled()
})