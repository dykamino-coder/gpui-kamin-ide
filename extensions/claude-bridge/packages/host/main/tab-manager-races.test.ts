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
import { syncUserData } from './sync/sync-client'
import type { ConnectionConfig } from '../shared/types'

const config = { serverUrl: 'ws://synthetic', token: 'synthetic-token', cwd: '/synthetic-project' } as ConnectionConfig
function manager() {
  const send = vi.fn()
  return { tabs: new TabManager({ isDestroyed: () => false, webContents: { send } } as any), send }
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

it('the prior sync cannot claim the replacement connection when an id is reused', async () => {
  const { tabs } = manager()
  let finish!: () => void
  vi.mocked(syncUserData).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: true })
  }))
  const id = tabs.createTab(config)
  const first = tabs.getConnection(id)!
  // The socket opens in parallel with sync so the history can be read.
  expect(first.connect).toHaveBeenCalledOnce()
  tabs.closeTab(id)
  expect(first.dispose).toHaveBeenCalledOnce()
  tabs.createTab(config, { id })
  const replacement = tabs.getConnection(id)!
  expect(replacement).not.toBe(first)
  expect(replacement.connect).toHaveBeenCalledOnce()
  finish()
  await flush()
  expect(tabs.getConnection(id)).toBe(replacement)
  expect(first.connect).toHaveBeenCalledOnce()
  expect(replacement.connect).toHaveBeenCalledOnce()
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

it('leaves the native neighbour to the strip while a workspace chooses its own', () => {
  const { tabs } = manager()
  const a = tabs.createTab(config)
  const b = tabs.createTab(config)
  const c = tabs.createTab(config)
  tabs.switchTab(a)
  tabs.closeTab(a, 'native')
  expect(tabs.getActiveTabId()).toBeNull()
  tabs.switchTab(b)
  tabs.closeTab(b)
  expect(tabs.getActiveTabId()).toBe(c)
})
