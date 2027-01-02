import { vi } from 'vitest'
import type { ConnectionConfig } from '../shared/types'

// Real tabs over connections that go nowhere: nothing is synced or logged.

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

export const config = { serverUrl: 'ws://synthetic', token: 'synthetic-token', cwd: '/synthetic-project' } as ConnectionConfig
export function manager() {
  const send = vi.fn()
  return { tabs: new TabManager({ isDestroyed: () => false, webContents: { send } } as any), send }
}
export const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
