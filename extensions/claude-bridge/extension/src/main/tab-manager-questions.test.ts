import { expect, it, vi } from 'vitest'

// A card's answer names its tab: only that tab's connection answers, and an
// answer for a request the tab no longer holds still settles the card.

vi.mock('./ws/connection-manager', () => ({ ConnectionManager: class {
  pending = new Set<string>()
  connect = vi.fn()
  disconnect = vi.fn()
  dispose = vi.fn()
  getState = () => ({ status: 'authenticated', authority: 'session', revision: 1 })
  getWorkspacePermission = () => 'bypassPermissions' as const
  getPermissionSelection = () => undefined
  getEngine = () => 'claude' as const
  setRendererMuted = vi.fn()
  getExtendedState = () => ({ status: 'authenticated' })
  hasPendingPermission = (id: string) => this.pending.has(id)
  respondPermission = vi.fn((id: string) => { this.pending.delete(id) })
  respondElicitation = vi.fn((id: string) => this.pending.delete(id) ? 'answered' : 'unknown')
  sendInput = vi.fn(() => this.open)
  open = true
} }))
vi.mock('./sync/sync-client', () => ({ syncUserData: vi.fn(), syncProjectData: vi.fn(), resetSyncTimers: vi.fn() }))
vi.mock('fs', () => ({ default: { appendFileSync: vi.fn() } }))
import { TabManager } from './tab-manager'
import type { ConnectionConfig } from '../shared/types'

function fixture() {
  const send = vi.fn()
  const tabs = new TabManager({ isDestroyed: () => false, webContents: { send } } as any)
  const a = tabs.createTab({ cwd: '/a' } as ConnectionConfig), b = tabs.createTab({ cwd: '/b' } as ConnectionConfig)
  const conn = (id: string) => tabs.getConnection(id) as any
  conn(a).pending.add('same'); conn(b).pending.add('same')
  return { tabs, a, b, conn, send }
}

it('a permission answer reaches only the named tab', () => {
  const f = fixture()
  f.tabs.respondPermission('same', 'allow_once', f.b)
  expect(f.conn(f.a).respondPermission).not.toHaveBeenCalled()
  expect(f.conn(f.b).respondPermission).toHaveBeenCalledWith('same', 'allow_once')
})

it('an elicitation answer reaches only the named tab', () => {
  const f = fixture()
  f.tabs.respondElicitation('same', 'accept', { response: 'ok' }, f.a)
  expect(f.conn(f.a).respondElicitation).toHaveBeenCalledWith('same', 'accept', { response: 'ok' })
  expect(f.conn(f.b).respondElicitation).not.toHaveBeenCalled()
})

it('input reports whether the tab took it', () => {
  const f = fixture()
  expect(f.tabs.sendInput(f.a, 'x')).toBe(true)
  f.conn(f.a).open = false
  expect(f.tabs.sendInput(f.a, 'x')).toBe(false)
  expect(f.tabs.sendInput('closed-tab', 'x')).toBe(false)
})

it('an answer the named tab no longer holds settles that card', () => {
  const f = fixture()
  f.tabs.respondPermission('gone', 'deny', f.a)
  f.tabs.respondElicitation('gone', 'dismiss', undefined, f.b)
  f.tabs.respondPermission('lost', 'deny', 'closed-tab')
  expect(f.send).toHaveBeenCalledWith('permission-resolved', f.a, { requestId: 'gone' })
  expect(f.send).toHaveBeenCalledWith('elicitation-resolved', f.b, { requestId: 'gone' })
  expect(f.send).toHaveBeenCalledWith('permission-resolved', 'closed-tab', { requestId: 'lost' })
})
