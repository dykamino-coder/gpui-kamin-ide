import { expect, it, vi } from 'vitest'

// A card's answer names its tab: only that tab's connection answers, and an
// answer for a request the tab no longer holds still settles the card.

vi.mock('./ws/kaminide-tab', () => ({ ConnectionManager: class {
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
  hasPendingMcp = (id: string) => this.pending.has(id)
  respondMcp = vi.fn()
  denyMcp = vi.fn()
  hasPendingPermission = (id: string) => this.pending.has(id)
  hasPendingElicitation = (id: string) => this.pending.has(id)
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
  f.tabs.questions.respondPermission('same', 'allow_once', f.b)
  expect(f.conn(f.a).respondPermission).not.toHaveBeenCalled()
  expect(f.conn(f.b).respondPermission).toHaveBeenCalledWith('same', 'allow_once')
})

it('an elicitation answer reaches only the named tab', () => {
  const f = fixture()
  f.tabs.questions.respondElicitation('same', 'accept', { response: 'ok' }, f.a)
  expect(f.conn(f.a).respondElicitation).toHaveBeenCalledWith('same', 'accept', { response: 'ok' })
  expect(f.conn(f.b).respondElicitation).not.toHaveBeenCalled()
})

it('input reports whether the tab took it', () => {
  const f = fixture()
  expect(f.tabs.acts.sendInput(f.a, 'x')).toBe(true)
  f.conn(f.a).open = false
  expect(f.tabs.acts.sendInput(f.a, 'x')).toBe(false)
  expect(f.tabs.acts.sendInput('closed-tab', 'x')).toBe(false)
})

it('an answer the named tab no longer holds settles that card', () => {
  const f = fixture()
  f.tabs.questions.respondPermission('gone', 'deny', f.a)
  f.tabs.questions.respondElicitation('gone', 'dismiss', undefined, f.b)
  f.tabs.questions.respondPermission('lost', 'deny', 'closed-tab')
  expect(f.send).toHaveBeenCalledWith('permission-resolved', f.a, { requestId: 'gone' })
  expect(f.send).toHaveBeenCalledWith('elicitation-resolved', f.b, { requestId: 'gone' })
  expect(f.send).toHaveBeenCalledWith('permission-resolved', 'closed-tab', { requestId: 'lost' })
})

it.each(['respondMcp', 'denyMcp'] as const)('requires one owner for %s', handler => {
  const f = fixture()
  f.tabs.questions[handler]('same', 'value')
  for (const id of [f.a, f.b]) expect(f.conn(id)[handler]).not.toHaveBeenCalled()
  f.conn(f.a).pending.delete('same')
  f.tabs.questions[handler]('same', 'value')
  expect(f.conn(f.b)[handler]).toHaveBeenCalledWith('same', 'value')
})

it.each(['permission', 'elicitation'])('requires one owner for a legacy %s response', kind => {
  const f = fixture()
  const respond = () => kind === 'permission'
    ? f.tabs.questions.respondPermission('same', 'allow_once')
    : f.tabs.questions.respondElicitation('same', 'accept', { response: 'ok' })
  const handler = kind === 'permission' ? 'respondPermission' : 'respondElicitation'
  respond()
  for (const id of [f.a, f.b]) {
    expect(f.conn(id)[handler]).not.toHaveBeenCalled()
    expect(f.conn(id).pending.has('same')).toBe(true)
  }
  f.conn(f.a).pending.delete('same')
  respond()
  expect(f.conn(f.a)[handler]).not.toHaveBeenCalled()
  expect(f.conn(f.b)[handler]).toHaveBeenCalledTimes(1)
})
