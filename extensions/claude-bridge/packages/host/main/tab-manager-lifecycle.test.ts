// The tab lifecycle contract: explicit ids, close for any tab, dormant restore.
import { describe, expect, it, vi } from 'vitest'

vi.mock('./ws/kaminide-tab', () => ({
  ConnectionManager: class {
    status = 'disconnected'
    connect = vi.fn(() => {
      this.status = 'connecting'
    })
    reconnect = vi.fn(() => {
      this.connect()
    })
    disconnect = vi.fn()
    disconnectForRebind = vi.fn()
    dispose = vi.fn()
    submitText = vi.fn()
    changeModel = vi.fn()
    goesTo = vi.fn((): { engine: 'codex'; model: string } | undefined => undefined)
    changeEffort = vi.fn()
    getSettingsDir = () => null
    // A socket carries it once the tab is attached (not dormant).
    requestEngineModels = vi.fn(() => this.status !== 'disconnected')
    sendInput = vi.fn()
    warmSession = vi.fn()
    getState = () => ({ status: this.status, authority: 'session', revision: 1 })
    getWorkspacePermission = () => 'bypassPermissions' as const
    getPermissionSelection = () => undefined
    getEngine = () => 'claude' as const
    setRendererMuted = vi.fn()
    getExtendedState = () => ({ status: this.status })
  },
}))
vi.mock('./sync/sync-client', () => ({
  syncUserData: vi.fn(async () => ({ ok: true })),
  syncProjectData: vi.fn(async () => ({ ok: true })),
  resetSyncTimers: vi.fn(),
}))
vi.mock('fs', () => ({ default: { appendFileSync: vi.fn() } }))
import { TabManager } from './tab-manager'
import { confirmConversation } from './resume-identity'
import { requestedTabId } from './tab-id'
import { configureOwnedNotices } from './notifications/owned-notices'
import type { ConnectionConfig } from '../shared/types'

const config = { serverUrl: 'ws://synthetic', token: 'synthetic-token', cwd: '/synthetic-project' } as ConnectionConfig
function manager() {
  const send = vi.fn()
  return { tabs: new TabManager({ isDestroyed: () => false, webContents: { send } } as any), send }
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('createTab: the caller names the tab', () => {
  it('creates under the caller-minted id and is idempotent for a retried create', () => {
    const { tabs } = manager()
    expect(tabs.createTab(config, { id: 'caller-minted-1' })).toBe('caller-minted-1')
    expect(tabs.createTab(config, { id: 'caller-minted-1' })).toBe('caller-minted-1')
    expect(tabs.size).toBe(1)
  })

  it('a late create never redirects a send aimed at the new id into the old active tab', () => {
    const { tabs } = manager()
    const old = tabs.createTab(config)
    // The caller gave up before the host answered; it still holds the id and
    // targets it explicitly. Before the create lands, the send reaches nobody.
    tabs.acts.submitText('caller-minted-2', 'hello', 'sub-1')
    expect(tabs.getConnection(old)!.submitText).not.toHaveBeenCalled()
    tabs.createTab(config, { id: 'caller-minted-2' })
    tabs.acts.submitText('caller-minted-2', 'hello', 'sub-2')
    expect(tabs.getConnection('caller-minted-2')!.submitText).toHaveBeenCalledExactlyOnceWith(
      'hello',
      'sub-2',
      undefined,
    )
    expect(tabs.getConnection(old)!.submitText).not.toHaveBeenCalled()
  })

  it('rejects a malformed caller id instead of inventing another one', () => {
    expect(requestedTabId(undefined)).toBeNull()
    expect(requestedTabId('0f6d1c2e-9a4b-4a8e-b7f1-3c2d1e0f9a8b')).toBe('0f6d1c2e-9a4b-4a8e-b7f1-3c2d1e0f9a8b')
    expect(() => requestedTabId('../x')).toThrow(/malformed/)
  })
})

describe('every tab list a view gets is numbered', () => {
  it('the snapshot a view asks for carries the revision of the last list sent', () => {
    const { tabs, send } = manager()
    const a = tabs.createTab(config)
    const b = tabs.createTab(config)
    const lists = send.mock.calls.filter(([channel]) => channel === 'tab:list-changed')
    const revisions = lists.map(([, , revision]) => revision)
    expect(revisions.every((r, i) => typeof r === 'number' && (i === 0 || r > revisions[i - 1]))).toBe(true)
    const snapshot = tabs.tabListSnapshot()
    expect(snapshot.revision).toBe(revisions.at(-1))
    expect(snapshot.tabs.map((t) => t.id)).toEqual([a, b])
    tabs.closeTab(a)
    expect(tabs.tabListSnapshot().revision).toBeGreaterThan(snapshot.revision)
  })
})

describe('closeTab works for any tab', () => {
  it('removes an inactive tab and reports the close', () => {
    const { tabs, send } = manager()
    const inactive = tabs.createTab(config)
    const active = tabs.createTab(config)
    tabs.closeTab(inactive)
    expect(tabs.listTabs().map((t) => t.id)).toEqual([active])
    expect(tabs.getActiveTabId()).toBe(active)
    expect(send).toHaveBeenCalledWith('tab:closed', inactive)
  })

  it('closing the last tab tells every view there is no active tab', () => {
    const { tabs, send } = manager()
    const only = tabs.createTab(config)
    send.mockClear()
    tabs.closeTab(only)
    expect(tabs.getActiveTabId()).toBeNull()
    expect(send).toHaveBeenCalledWith('tab:switched', null, expect.any(Number), expect.any(Number))
  })

  it('closing every tab at once ends with no active tab in every view', () => {
    const { tabs, send } = manager()
    tabs.createTab(config)
    tabs.createTab(config)
    send.mockClear()
    tabs.closeAllTabs()
    const switches = send.mock.calls.filter(([channel]) => channel === 'tab:switched')
    expect(switches.map(([, id]) => id)).toEqual([null])
  })

  it('reports tab:closed for an id the host no longer holds, so a view cannot keep it', () => {
    const { tabs, send } = manager()
    tabs.closeTab('stale-tab-from-previous-child')
    expect(send).toHaveBeenCalledExactlyOnceWith('tab:closed', 'stale-tab-from-previous-child')
  })

  it('closes every notice the tab owns and no other tab\'s', () => {
    const host = { show: vi.fn(() => new Promise<string | undefined>(() => {})), close: vi.fn() }
    configureOwnedNotices(host)
    try {
      const { tabs } = manager()
      const closing = tabs.createTab(config, { id: 'closing-tab' })
      tabs.createTab(config, { id: 'staying-tab' })
      tabs.closeTab(closing)
      expect(host.close).toHaveBeenCalledExactlyOnceWith('tab/closing-tab')
    } finally {
      configureOwnedNotices(null)
    }
  })
})

describe('restored tabs are dormant until the user acts', () => {
  it('a foreground restore shows the tab but attaches nothing, even when switched to', async () => {
    const { tabs } = manager()
    const id = tabs.resumeSession({ ...config, conversationId: 'stored-conversation' }, { dormant: true })
    await flush()
    tabs.switchTab(id)
    await flush()
    expect(tabs.getConnection(id)!.connect).not.toHaveBeenCalled()
    expect(tabs.listTabs()[0].dormant).toBe(true)
  })

  it('a background restore stays detached on its first switch', async () => {
    const { tabs } = manager()
    const id = tabs.resumeSession({ ...config, conversationId: 'stored' }, { background: true, dormant: true })
    tabs.switchTab(id)
    await flush()
    expect(tabs.getConnection(id)!.connect).not.toHaveBeenCalled()
  })

  it('typing attaches once; the message is handed to the attaching connection', async () => {
    const { tabs } = manager()
    const id = tabs.resumeSession({ ...config, conversationId: 'stored' }, { dormant: true })
    tabs.acts.warmSession(id)
    tabs.acts.warmSession(id)
    tabs.acts.submitText(id, 'continue', 'sub-3')
    await flush()
    const connection = tabs.getConnection(id)!
    expect(connection.connect).toHaveBeenCalledTimes(1)
    expect(connection.submitText).toHaveBeenCalledExactlyOnceWith('continue', 'sub-3', undefined)
    expect(tabs.listTabs()[0].dormant).toBeUndefined()
  })

  it('a model or engine pick attaches it too, and the connection gets the pick', async () => {
    const { tabs } = manager()
    const id = tabs.resumeSession({ ...config, conversationId: 'stored' }, { dormant: true })
    const connection = tabs.getConnection(id)!
    vi.spyOn(connection, 'changeModel').mockImplementation(() => {
      vi.spyOn(connection, 'goesTo').mockReturnValue({ engine: 'codex', model: 'gpt-6.2-sol' })
    })
    tabs.acts.changeModel(id, 'gpt-6.2-sol', 'codex', 'turn-1')
    // The pages hear of the pick, and write their messages for it.
    expect(tabs.listTabs()[0]).toMatchObject({ engine: 'claude', goesTo: { engine: 'codex', model: 'gpt-6.2-sol' } })
    await flush()
    expect(connection.connect).toHaveBeenCalledTimes(1)
    expect(connection.changeModel).toHaveBeenCalledExactlyOnceWith('gpt-6.2-sol', 'codex', 'turn-1')
    expect(tabs.listTabs()[0].dormant).toBeUndefined()
  })

  it('wakes only the effort target and clears old settings on engine change', async () => {
    const { tabs } = manager()
    const id = tabs.resumeSession({ ...config, conversationId: 'stored' }, { dormant: true })
    const other = tabs.resumeSession({ ...config, conversationId: 'other' }, { dormant: true })
    tabs.acts.changeEffort(id, 'medium')
    await flush()
    const connection = tabs.getConnection(id)!
    expect(connection.connect).toHaveBeenCalledTimes(1)
    expect(connection.changeEffort).toHaveBeenCalledExactlyOnceWith('medium')
    expect(tabs.getConnection(other)!.connect).not.toHaveBeenCalled()
    tabs.updateTabSessionInfo(id, 'max', 'claude-opus-5-5')
    tabs.updateTabSessionInfo(id)
    expect(tabs.getTab(id)?.effort).toBe('max')
    vi.spyOn(connection, 'getEngine').mockReturnValue('codex')
    tabs.updateTabSessionInfo(id)
    expect(tabs.getTab(id)?.effort).toBeUndefined()
    expect(tabs.getTab(id)?.model).toBeUndefined()
  })

  it('its model menu asks over another attached chat and stays dormant', async () => {
    const { tabs } = manager()
    const live = tabs.createTab(config)
    await flush()
    vi.spyOn(tabs.getConnection(live)!, 'getState').mockReturnValue({ status: 'connected' } as never)
    const id = tabs.resumeSession({ ...config, conversationId: 'stored' }, { dormant: true })
    tabs.acts.requestEngineModels(id, 'codex', true)
    expect(tabs.getConnection(live)!.requestEngineModels).toHaveBeenCalledExactlyOnceWith('codex', true)
    expect(tabs.getConnection(id)!.connect).not.toHaveBeenCalled()
    expect(tabs.isDormant(id)).toBe(true)
  })

  it('with no chat attached, asking for the sign-in state opens none', async () => {
    const { tabs } = manager()
    const id = tabs.resumeSession({ ...config, conversationId: 'stored' }, { dormant: true })
    tabs.acts.requestEngineModels(id, 'claude', true)
    await flush()
    expect(tabs.getConnection(id)!.connect).not.toHaveBeenCalled()
    expect(tabs.isDormant(id)).toBe(true)
  })

  it('with no chat attached, its model menu attaches it and the request waits for it', async () => {
    const { tabs } = manager()
    const id = tabs.resumeSession({ ...config, conversationId: 'stored' }, { dormant: true })
    tabs.acts.requestEngineModels(id, 'codex', false)
    await flush()
    const connection = tabs.getConnection(id)!
    expect(connection.requestEngineModels).toHaveBeenLastCalledWith('codex', false, true)
    expect(connection.connect).toHaveBeenCalledTimes(1)
    expect(tabs.isDormant(id)).toBe(false)
    // Attached first: a chat left asleep by itself is not one the person disconnected.
    expect(vi.mocked(connection.connect).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(connection.requestEngineModels).mock.invocationCallOrder.at(-1)!)
  })
})

describe('resume follows the createTab contract', () => {
  it('names the tab by the caller id and never opens a second tab for one conversation', () => {
    const { tabs } = manager()
    const first = tabs.resumeSession({ ...config, conversationId: 'conv-x' }, { id: 'caller-resume-1' })
    expect(first).toBe('caller-resume-1')
    // A retry (new caller id) or a late duplicate returns the tab that holds it.
    expect(tabs.resumeSession({ ...config, conversationId: 'conv-x' }, { id: 'caller-resume-2' })).toBe(
      'caller-resume-1',
    )
    expect(tabs.size).toBe(1)
  })

  it('reuses a resumed tab by its original ID after the server selects a chain tip', () => {
    const { tabs } = manager()
    const request = { ...config, conversationId: 'old' }
    const id = tabs.resumeSession(request)
    const tab = tabs.getTab(id)!
    confirmConversation(tab, 'tip')
    confirmConversation(tab, 'tip')
    expect(tabs.resumeSession(request)).toBe(id)
    expect(tabs.resumeSession(request, { id })).toBe(id)
    expect(tabs.resumeSession({ ...config, conversationId: 'tip' })).toBe(id)
    expect(tabs.size).toBe(1)
    expect(tab.connection.connect).toHaveBeenCalledTimes(1)
    tabs.closeTab(id)
    expect(tabs.resumeSession(request)).not.toBe(id)
  })

  it('forgets a resume alias on reset or replacement and scopes it to the account', () => {
    for (const next of [null, 'replacement']) {
      const { tabs } = manager()
      const request = { ...config, conversationId: 'old' }
      const id = tabs.resumeSession(request)
      const tab = tabs.getTab(id)!
      confirmConversation(tab, 'tip')
      expect(() => tabs.resumeSession({ ...request, token: 'other' }, { id })).toThrow(/another chat/)
      confirmConversation(tab, next)
      if (!next) confirmConversation(tab, 'fresh')
      expect(tabs.resumeSession(request)).not.toBe(id)
    }
  })

  it('rejects a caller id that already names a different chat', () => {
    const { tabs } = manager()
    tabs.createTab(config, { id: 'caller-minted-9' })
    expect(() => tabs.createTab({ ...config, cwd: '/elsewhere' }, { id: 'caller-minted-9' })).toThrow(/another chat/)
  })
})
