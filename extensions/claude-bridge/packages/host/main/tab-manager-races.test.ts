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
vi.mock('./sync/sync-client', () => ({
  syncUserData: vi.fn(async () => ({ ok: true })),
  syncProjectData: vi.fn(async () => ({ ok: true })),
  resetSyncTimers: vi.fn(),
}))
vi.mock('fs', () => ({ default: { appendFileSync: vi.fn() } }))
import { TabManager } from './tab-manager'
import type { ConnectionConfig } from '../shared/types'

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
it('registers each restored chat before admission and releases its folder only on the last close', () => {
  const { tabs } = manager()
  const opened = tabs.onProjectOpened = vi.fn()
  const closed = tabs.onProjectClosed = vi.fn()
  const one = { ...config, conversationId: 'one' }
  const id = tabs.resumeSession(one)
  expect(opened).toHaveBeenCalledBefore(vi.mocked(tabs.getConnection(id)!.connect))
  expect(tabs.resumeSession(one)).toBe(id)
  const other = tabs.resumeSession({ ...config, conversationId: 'two' }, { background: true, dormant: true })
  expect(tabs.getConnection(other)!.connect).not.toHaveBeenCalled()
  expect(opened.mock.calls).toEqual([[config.cwd], [config.cwd]])
  tabs.closeTab(id)
  expect(closed).not.toHaveBeenCalled()
  tabs.closeTab(other)
  expect(closed.mock.calls).toEqual([[config.cwd]])
})
