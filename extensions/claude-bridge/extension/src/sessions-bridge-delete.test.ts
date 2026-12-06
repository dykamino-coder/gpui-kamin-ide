import { describe, expect, it, vi } from 'vitest'

let onSessionsChangedHandler: ((e: { added: any[]; removed: any[]; changed: any[] }) => void) | undefined
const kaminState = vi.hoisted(() => ({
  all: [] as any[],
  deleteSession: vi.fn(),
}))

vi.mock('kaminide', () => ({
  sessions: {
    get all() {
      return kaminState.all
    },
    active: undefined,
    projects: [],
    onDidChangeActiveSession: () => ({ dispose() {} }),
    onDidChangeSessions: (cb: typeof onSessionsChangedHandler) => {
      onSessionsChangedHandler = cb
      return { dispose() {} }
    },
    updateSession: vi.fn(),
    deleteSession: (id: string) => kaminState.deleteSession(id),
  },
}))

vi.mock('./shim/host-compat', () => ({
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeListener: vi.fn() },
  getDisplayedTab: () => null,
  onDisplayedTabChange: () => () => {},
  setSessionActivateHandler: vi.fn(),
}))

vi.mock('./main/ws/connection-manager', () => ({
  ConnectionManager: class {},
}))

import { SessionsBridge } from './sessions-bridge'

function setup(opts: { deleteResult?: { ok: boolean; error?: string }; connected?: boolean } = {}) {
  onSessionsChangedHandler = undefined
  kaminState.deleteSession.mockReset()
  const deleteConversationData = vi.fn(async () => opts.deleteResult ?? { ok: true })
  const removeSavedSession = vi.fn()
  const closeTab = vi.fn()
  const tm = {
    onTabClosing: undefined as any,
    onDidChangeTabs: () => () => {},
    getActiveTabId: () => null,
    getTab: () => undefined,
    getConnection: () => undefined,
    getFirstConnection: () => (opts.connected === false ? undefined : { deleteConversationData }),
    closeTab,
  }
  const host = {
    getTabManager: () => tm,
    getConfigStore: () => ({
      get: () => ({ token: '', serverUrl: 'ws://synthetic' }),
      removeSavedSession,
    }),
  }
  const bridge = new SessionsBridge(host as any, () => {})
  bridge.install()
  return { bridge, deleteConversationData, removeSavedSession, closeTab }
}

describe('SessionsBridge explicit conversation deletion', () => {
  it('snapshot diff (e.removed) without explicit delete command never touches server data', () => {
    const { bridge, deleteConversationData, removeSavedSession } = setup()
    onSessionsChangedHandler!({
      added: [],
      changed: [],
      removed: [
        {
          id: 'kamin-removed',
          name: 'Dropped from snapshot',
          metadata: { bridge: { conversationId: 'conv-keep', engine: 'claude' } },
        },
      ],
    })
    expect(deleteConversationData).not.toHaveBeenCalled()
    expect(removeSavedSession).not.toHaveBeenCalled()
    expect(kaminState.deleteSession).not.toHaveBeenCalled()
    bridge.dispose()
  })

  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: explicit deleteSession deletes on server first, then removes saved entry and KaminIDE session',
    async (engine) => {
      const order: string[] = []
      const { bridge, deleteConversationData, removeSavedSession } = setup()
      deleteConversationData.mockImplementation(async () => {
        order.push('server')
        return { ok: true }
      })
      removeSavedSession.mockImplementation(() => order.push('saved'))
      kaminState.deleteSession.mockImplementation(() => order.push('kamin'))
      kaminState.all = [
        {
          id: `kamin-${engine}`,
          name: `Saved ${engine}`,
          metadata: { bridge: { conversationId: `conv-${engine}`, engine } },
        },
      ]

      const res = await bridge.deleteSession(`kamin-${engine}`)
      expect(res).toEqual({ ok: true })
      expect(deleteConversationData).toHaveBeenCalledExactlyOnceWith(`conv-${engine}`)
      expect(removeSavedSession).toHaveBeenCalledExactlyOnceWith(`conv-${engine}`)
      expect(kaminState.deleteSession).toHaveBeenCalledExactlyOnceWith(`kamin-${engine}`)
      expect(order).toEqual(['server', 'saved', 'kamin'])
      bridge.dispose()
    },
  )

  it('keeps local saved entry and KaminIDE session when server deletion fails or Bridge is disconnected', async () => {
    kaminState.all = [
      { id: 'kamin-fail', name: 'Keep me', metadata: { bridge: { conversationId: 'conv-fail', engine: 'codex' } } },
    ]
    const refused = setup({ deleteResult: { ok: false, error: 'Engine cleanup failed' } })
    expect(await refused.bridge.deleteSession('kamin-fail')).toEqual({ ok: false, error: 'Engine cleanup failed' })
    expect(refused.removeSavedSession).not.toHaveBeenCalled()
    expect(kaminState.deleteSession).not.toHaveBeenCalled()
    refused.bridge.dispose()

    const offline = setup({ connected: false })
    expect(await offline.bridge.deleteSession('kamin-fail')).toEqual({
      ok: false,
      error: 'Bridge is not connected; the conversation was not deleted.',
    })
    expect(offline.removeSavedSession).not.toHaveBeenCalled()
    expect(kaminState.deleteSession).not.toHaveBeenCalled()
    offline.bridge.dispose()
  })
})
