import fs from 'fs'
import { expect, it, vi } from 'vitest'

vi.mock('./ws/kaminide-tab', () => ({
  ConnectionManager: class {
    status = 'disconnected'
    connect = vi.fn(() => {
      this.status = 'connecting'
    })
    disconnect = vi.fn()
    dispose = vi.fn()
    getState = () => ({ status: this.status, authority: 'session', revision: 1 })
    getWorkspacePermission = () => 'bypassPermissions' as const
    getPermissionSelection = () => undefined
    getEngine = () => 'claude' as const
    setRendererMuted = vi.fn()
    getExtendedState = () => ({ status: this.status })
  },
}))
vi.mock('@kamin/bridge-host/main/sync/sync-client', () => ({
  syncUserData: vi.fn(async () => ({ ok: true })),
  syncProjectData: vi.fn(async () => ({ ok: true })),
  resetSyncTimers: vi.fn(),
}))
vi.mock('fs', () => ({ default: { appendFileSync: vi.fn() } }))
import { TabManager } from './tab-manager'
import type { ConnectionConfig } from '@kamin/bridge-host/shared/types'

const config = { serverUrl: 'ws://synthetic', token: 'synthetic-token', cwd: '/synthetic-project' } as ConnectionConfig
function manager() {
  const send = vi.fn()
  return { tabs: new TabManager({ isDestroyed: () => false, webContents: { send } } as any), send }
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

it('the prior sync cannot claim the replacement connection when an id is reused', async () => {
  const { tabs } = manager()
  const id = tabs.createTab(config)
  const first = tabs.getConnection(id)!
  tabs.closeTab(id)
  tabs.createTab(config, { id })
  await flush()
  expect(first.connect).not.toHaveBeenCalled()
  expect(tabs.getConnection(id)!.connect).toHaveBeenCalledOnce()
})
it('rejects a resume id owned by a different chat', () => {
  const { tabs } = manager()
  const id = tabs.resumeSession({ ...config, conversationId: 'one' })
  expect(() => tabs.resumeSession({ ...config, conversationId: 'two' }, { id })).toThrow(/another chat/)
})
it('keeps tab creation, resume and switching off the synchronous debug log', () => {
  const { tabs } = manager()
  vi.mocked(fs.appendFileSync).mockClear()
  const id = tabs.createTab(config)
  tabs.resumeSession({ ...config, conversationId: 'one', sessionLabel: 'private' })
  tabs.switchTab(id)
  expect(fs.appendFileSync).not.toHaveBeenCalled()
})