import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./ws/kaminide-tab', () => ({ ConnectionManager: class {
  status = 'disconnected'
  connect = vi.fn(() => { this.status = 'connecting' })
  reconnect = vi.fn(() => { this.connect() })
  disconnect = vi.fn()
  disconnectForRebind = vi.fn()
  dispose = vi.fn()
  getState = () => ({ status: 'authenticated', authority: 'session', revision: 1 })
  getWorkspacePermission = () => 'bypassPermissions' as const
  getPermissionSelection = () => undefined
  getEngine = () => 'claude' as const
  setRendererMuted = vi.fn()
  getExtendedState = () => ({ status: this.status })
} }))
vi.mock('./sync/sync-client', () => ({ syncUserData: vi.fn(), syncProjectData: vi.fn(), resetSyncTimers: vi.fn() }))
vi.mock('fs', async (original) => ({
  ...await original<typeof import('node:fs')>(),
  default: { appendFileSync: vi.fn() },
}))
import { TabManager } from './tab-manager'
import { catchUp, resyncParts } from '../catch-up'
import { resetSyncTimers, syncUserData, syncProjectData, type SyncResult } from './sync/sync-client'
import type { ConnectionConfig } from '../shared/types'

const config = { cwd: '/synthetic-project' } as ConnectionConfig
afterEach(() => {
  vi.mocked(syncUserData).mockReset()
  vi.mocked(syncProjectData).mockReset()
})
function manager(storage?: string) {
  return new TabManager({ isDestroyed: () => false, webContents: { send: vi.fn() } } as any, storage)
}

it('keeps a manual disconnect across switches, Zen, wake requests and restarts until explicit reconnect', () => {
  const root = mkdtempSync(join(tmpdir(), 'tab-choice-'))
  try {
    const cfg = { ...config, conversationId: 'ours', token: 'one' }
    const first = manager(root)
    const a = first.resumeSession(cfg, { background: true })
    first.disconnectTab(a)
    first.switchTab(a)
    expect(first.getConnection(a)!.connect).not.toHaveBeenCalled()
    first.dispose()
    const next = manager(root)
    const b = next.resumeSession(cfg)
    next.acts.showBeside(b, true)
    next.switchTab(b)
    next.attachDormant(b, true)
    next.acts.warmSession(b)
    expect(next.listTabs()[0]).toMatchObject({ manuallyDisconnected: true })
    expect(next.getConnection(b)!.connect).not.toHaveBeenCalled()
    for (const other of [{ ...cfg, token: 'two' }, { ...cfg, conversationId: 'other' }]) {
      const separate = manager(root)
      const id = separate.resumeSession(other)
      expect(separate.getConnection(id)!.connect).toHaveBeenCalledOnce()
      separate.dispose()
    }
    next.reconnectTab(b)
    expect(next.getConnection(b)!.connect).toHaveBeenCalledOnce()
    next.dispose()
    const last = manager(root)
    const c = last.resumeSession(cfg)
    expect(last.getConnection(c)!.connect).toHaveBeenCalledOnce()
    last.dispose()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

describe('tab-owned close cleanup', () => {
  for (const conversationId of [undefined, 'known-conversation']) {
    it(`cleans ${conversationId ? 'identified' : 'unidentified'} tab before disconnect/removal exactly once`, () => {
      const tabs = manager(), id = tabs.createTab(config), other = tabs.createTab(config)
      const tab = tabs.getTab(id)!
      tab.conversationId = conversationId
      const onClose = vi.fn(closing => {
        expect(closing).toBe(tab)
        expect(tabs.getTab(id)).toBe(tab)
        expect(tab.connection.dispose).not.toHaveBeenCalled()
      })
      tabs.onTabClosing = onClose
      tabs.closeTab(id)
      tabs.closeTab(id)
      tabs.closeTab('missing')
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(tab.connection.dispose).toHaveBeenCalledExactlyOnceWith({ endSession: true })
      expect(tabs.getTab(id)).toBeUndefined()
      expect(tabs.getConnection(other)!.dispose).not.toHaveBeenCalled()
      expect(tabs.getActiveTabId()).toBe(other)
    })
  }

  it('closes every identified and unidentified tab during close-all', () => {
    const tabs = manager(), first = tabs.createTab(config), second = tabs.createTab(config)
    tabs.getTab(second)!.conversationId = 'known-conversation'
    const onClose = vi.fn()
    tabs.onTabClosing = onClose
    tabs.closeAllTabs()
    tabs.closeAllTabs()
    expect(onClose.mock.calls.map(([tab]) => tab.id)).toEqual([first, second])
    expect(tabs.size).toBe(0)
  })

  it('does not connect dormant restored tabs during bulk close', () => {
    const tabs = manager()
    const first = tabs.resumeSession({ ...config, conversationId: 'first' }, { background: true })
    const second = tabs.resumeSession({ ...config, conversationId: 'second' }, { background: true })
    tabs.switchTab(first)
    const connections = [tabs.getConnection(first)!, tabs.getConnection(second)!]
    for (const connection of connections) vi.mocked(connection.connect).mockClear()
    tabs.closeAllTabs()
    for (const connection of connections) {
      expect(connection.connect).not.toHaveBeenCalled()
      expect(connection.dispose).toHaveBeenCalledExactlyOnceWith({ endSession: true })
    }
    expect(tabs.getActiveTabId()).toBeNull()
  })
})

describe('initial connection ownership', () => {
  it('refreshes only the opening chat scopes and reuses the upload during the socket handshake', async () => {
    const tabs = manager()
    const cfg = { ...config, serverUrl: 'http://synthetic.invalid', token: 'synthetic-token' }
    vi.mocked(resetSyncTimers).mockClear()
    vi.mocked(syncUserData).mockResolvedValue({ ok: true })
    vi.mocked(syncProjectData).mockResolvedValue({ ok: true })
    const id = tabs.resumeSession({ ...cfg, conversationId: 'restored' })
    expect(resetSyncTimers).not.toHaveBeenCalled()
    expect(syncUserData).toHaveBeenCalledWith(cfg.serverUrl, cfg.token, { force: true })
    expect(syncProjectData).toHaveBeenCalledWith(cfg.serverUrl, cfg.token, cfg.cwd, { force: true })
    expect(await tabs.getConnection(id)!.prepareHookSnapshot!()).toBe(true)
    expect(syncUserData).toHaveBeenLastCalledWith(cfg.serverUrl, cfg.token, { force: false })
    expect(syncProjectData).toHaveBeenLastCalledWith(cfg.serverUrl, cfg.token, cfg.cwd, { force: false })
  })

  it('opens the socket while collecting both hook scopes and leaves create to the handshake', async () => {
    let finish!: () => void
    vi.mocked(syncUserData).mockRejectedValueOnce(new Error('unreadable user configuration'))
    vi.mocked(syncProjectData).mockImplementationOnce(() => new Promise<SyncResult>(resolve => {
      finish = () => resolve({ ok: true })
    }))
    const tabs = manager()
    const id = tabs.createTab({ ...config, serverUrl: 'http://synthetic.invalid', token: 'synthetic-token' })
    const connection = tabs.getConnection(id)!
    expect(syncProjectData).toHaveBeenCalledExactlyOnceWith('http://synthetic.invalid', 'synthetic-token', config.cwd, { force: true })
    await new Promise(resolve => setImmediate(resolve))
    expect(connection.connect).toHaveBeenCalledTimes(1)
    finish()
    await new Promise(resolve => setImmediate(resolve))
    expect(connection.connect).toHaveBeenCalledTimes(1)
  })

  for (const resume of [false, true]) {
    for (const failSync of [false, true]) {
      it(`${resume ? 'resume' : 'create'} activates during ${failSync ? 'failed' : 'successful'} sync without double connecting`, async () => {
        let finish!: () => void
        vi.mocked(syncUserData).mockImplementationOnce(() => new Promise<SyncResult>((resolve, reject) => {
          finish = () => failSync ? reject(new Error('Synthetic sync failure')) : resolve({ ok: true })
        }))
        const tabs = manager(), cfg = { ...config, serverUrl: 'http://synthetic.invalid', token: 'synthetic-token' }
        const id = resume ? tabs.resumeSession({ ...cfg, conversationId: 'known-conversation' }) : tabs.createTab(cfg)
        const connection = tabs.getConnection(id)!
        tabs.switchTab(id)
        tabs.switchTab(id)
        expect(tabs.getActiveTabId()).toBe(id)
        expect(connection.connect).toHaveBeenCalledTimes(1)
        finish()
        await vi.waitFor(() => expect(connection.connect).toHaveBeenCalledTimes(1))
        tabs.switchTab(id)
        expect(connection.connect).toHaveBeenCalledTimes(1)
      })
    }
  }

  for (const resume of [false, true]) {
    for (const action of ['close', 'disconnect', 'reconnect', 'dispose'] as const) {
      it(`does not resurrect pending ${resume ? 'resume' : 'create'} after ${action}`, async () => {
        let finish!: () => void
        vi.mocked(syncUserData).mockImplementationOnce(() => new Promise<SyncResult>(resolve => { finish = () => resolve({ ok: true }) }))
        const tabs = manager(), cfg = { ...config, serverUrl: 'http://synthetic.invalid', token: 'synthetic-token' }
        const id = resume ? tabs.resumeSession({ ...cfg, conversationId: 'known-conversation' }) : tabs.createTab(cfg)
        const connection = tabs.getConnection(id)!
        if (action === 'close') tabs.closeTab(id)
        if (action === 'disconnect') tabs.disconnectTab(id)
        if (action === 'reconnect') tabs.reconnectTab(id)
        if (action === 'dispose') tabs.dispose()
        finish()
        // Flush both sync stages and their completion callback.
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(connection.connect).toHaveBeenCalledTimes(action === 'reconnect' ? 2 : 1)
      })
    }
  }
  for (const resume of [false, true]) {
    it(`lazily connects background ${resume ? 'resume' : 'create'} exactly once`, () => {
      const tabs = manager()
      const id = resume ? tabs.resumeSession({ ...config, conversationId: 'known-conversation' }, { background: true })
        : tabs.createTab(config, { background: true })
      const connection = tabs.getConnection(id)!
      expect(connection.connect).not.toHaveBeenCalled()
      tabs.switchTab(id)
      tabs.switchTab(id)
      expect(connection.connect).toHaveBeenCalledTimes(1)
    })
  }
})

describe('only the shown tab forwards its live transcript', () => {
  it('keeps just the foreground transcript live across creation, resume and wake', () => {
    const tabs = manager()
    const a = tabs.createTab(config)
    const b = tabs.resumeSession({ ...config, conversationId: 'second' })
    const c = tabs.createTab(config)
    const d = tabs.createTab(config, { background: true, dormant: true })
    tabs.attachDormant(d)
    for (const id of [a, b, d]) expect(tabs.getConnection(id)!.setRendererMuted).toHaveBeenLastCalledWith(true)
    expect(tabs.getConnection(c)!.setRendererMuted).toHaveBeenLastCalledWith(false)
    tabs.closeTab(c)
    expect(tabs.getConnection(d)!.setRendererMuted).toHaveBeenLastCalledWith(false)
  })

  it('switching away mutes the tab left behind and unmutes the one shown', () => {
    const tabs = manager(), a = tabs.createTab(config), b = tabs.createTab(config)
    tabs.switchTab(a)
    const muteA = tabs.getConnection(a)!.setRendererMuted as ReturnType<typeof vi.fn>
    const muteB = tabs.getConnection(b)!.setRendererMuted as ReturnType<typeof vi.fn>
    muteA.mockClear(); muteB.mockClear()
    tabs.switchTab(b)
    expect(muteA).toHaveBeenLastCalledWith(true)
    expect(muteB).toHaveBeenLastCalledWith(false)
    muteA.mockClear()
    tabs.switchTab(b)
    expect(muteA).not.toHaveBeenCalled()
    expect(muteB).toHaveBeenLastCalledWith(false)
  })

  it('replays a missed click in Zen and carries its number, never its session, to the next switch', () => {
    const send = vi.fn()
    const tabs = new TabManager({ isDestroyed: () => false, webContents: { send } } as never)
    const [a, b, c] = ['a', 'b', 'c'].map(() => tabs.createTab(config))
    tabs.selecting('native-b', 4, () => tabs.switchTab(b))
    tabs.selecting('native-c', 5, () => tabs.switchTab(c))
    const live = send.mock.calls.filter(([channel]) => channel === 'tab:switched').at(-1)!
    expect(live).toEqual(['tab:switched', c, expect.any(Number), expect.any(Number), { session: 'native-c', choice: 5 }])
    const replay = vi.fn()
    catchUp({ getTabManager: () => tabs, catchUpSink: () => replay }, [], resyncParts(null))
    expect(replay).toHaveBeenCalledWith(...live)
    tabs.switchTab(a)
    expect(tabs.activeSwitch().receipt).toEqual({ choice: 5 })
    // A deferred activation was superseded before the tab could be paired.
    tabs.selecting(undefined, 6, () => tabs.createTab(config))
    const fresh = tabs.getActiveTabId()!
    expect(tabs.activeSwitch()).toMatchObject({ tabId: fresh, receipt: { choice: 6 } })
    tabs.closeTab(fresh, 'native')
    expect(tabs.activeSwitch()).toMatchObject({ tabId: null, receipt: { choice: 6 } })
    tabs.switchTab(c)
    expect(tabs.activeSwitch().receipt).toEqual({ choice: 6 })
  })

  it('repeats the last switch with its own sequence number without switching', () => {
    const send = vi.fn()
    const tabs = new TabManager({ isDestroyed: () => false, webContents: { send } } as any)
    const a = tabs.createTab(config)
    tabs.switchTab(a)
    const switched = send.mock.calls.filter(([channel]) => channel === 'tab:switched').at(-1)!
    const before = send.mock.calls.length
    expect(tabs.activeSwitch()).toEqual({ tabId: a, seq: switched[2], generation: switched[3] })
    expect(send.mock.calls.length).toBe(before)
  })
})
// The native session strip lists every open chat by title or, while it has
// none, by label: two chats of different folders were both "#1".
describe('tab labels', () => {
  it('are unique among open tabs, across folders and restored tabs', () => {
    const tabs = manager()
    const restore = (id: string, label: string, cwd: string) =>
      tabs.resumeSession({ cwd, conversationId: id } as never, { background: true, restored: { id, label, createdAt: '2026-12-10T00:00:00Z' } })
    restore('r1', '#1', '/project-a')
    restore('r2', '#1', '/project-b')
    restore('r3', 'Named', '/project-b')
    tabs.createTab({ cwd: '/project-a' } as ConnectionConfig)
    tabs.createTab({ cwd: '/project-c' } as ConnectionConfig)
    const labels = tabs.listTabs().map((tab) => tab.label)
    expect(labels).toHaveLength(5)
    expect(new Set(labels).size).toBe(5)
    expect(labels[0]).toBe('#1')
    expect(labels[2]).toBe('Named')
  })
})
// The hook upload no longer holds a reopened chat's socket: the resume goes
// out with configPending and the upload result follows (connection-manager).
describe('connecting around the hook upload', () => {
  it('connects both sockets before the upload ends and never reconnects on completion', async () => {
    let finish!: (result: SyncResult) => void
    vi.mocked(syncUserData).mockReturnValue(new Promise<SyncResult>((resolve) => (finish = resolve)))
    const tabs = manager()
    const reopened = tabs.resumeSession({ ...config, conversationId: 'known' })
    const fresh = tabs.createTab(config)
    expect(tabs.getConnection(reopened)!.connect).toHaveBeenCalledTimes(1)
    expect(tabs.getConnection(fresh)!.connect).toHaveBeenCalledTimes(1)
    finish({ ok: true })
    await vi.waitFor(() => expect(tabs.getConnection(fresh)!.connect).toHaveBeenCalledTimes(1))
    expect(tabs.getConnection(reopened)!.connect).toHaveBeenCalledTimes(1)
  })
})
