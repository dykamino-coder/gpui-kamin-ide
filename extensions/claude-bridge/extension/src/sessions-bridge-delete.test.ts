import { describe, expect, it, vi } from 'vitest'

let onSessionsChangedHandler: ((e: { added: any[]; removed: any[]; changed: any[] }) => void) | undefined

vi.mock('kaminide', () => ({
  sessions: {
    all: [],
    active: undefined,
    projects: [],
    onDidChangeActiveSession: () => ({ dispose() {} }),
    onDidChangeSessions: (cb: typeof onSessionsChangedHandler) => {
      onSessionsChangedHandler = cb
      return { dispose() {} }
    },
    updateSession: vi.fn(),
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

describe('SessionsBridge conversation deletion on KaminIDE remove', () => {
  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: deletes server conversation data and saved entry when a KaminIDE session is removed',
    async (engine) => {
      onSessionsChangedHandler = undefined
      const deleteConversationData = vi.fn(async () => ({ ok: true }))
      const removeSavedSession = vi.fn()
      const closeTab = vi.fn()
      const tm = {
        onTabClosing: undefined as any,
        onDidChangeTabs: () => () => {},
        getActiveTabId: () => null,
        getTab: () => undefined,
        getFirstConnection: () => ({ deleteConversationData }),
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
      expect(onSessionsChangedHandler).toBeDefined()

      onSessionsChangedHandler!({
        added: [],
        changed: [],
        removed: [
          {
            id: `kamin-${engine}`,
            name: `Saved ${engine}`,
            metadata: { bridge: { conversationId: `conv-${engine}`, engine } },
          },
        ],
      })

      expect(removeSavedSession).toHaveBeenCalledExactlyOnceWith(`conv-${engine}`)
      expect(deleteConversationData).toHaveBeenCalledExactlyOnceWith(`conv-${engine}`)
      bridge.dispose()
    },
  )
})
