// A tab the user closed stays closed: neither the warm pool (which runs again
// after set-config) nor a config-driven re-activation brings it back. Only the
// user opening that session again does.
import { describe, expect, it, vi } from 'vitest'
import type { BridgeHost } from './bridge-host'

const session = vi.hoisted(() => ({
  id: 'closed-session',
  projectId: 'p1',
  open: true,
  lastOpened: 1,
  name: 'Chat',
  metadata: { bridge: { conversationId: 'conv-closed', cwd: null } },
}))
vi.mock('kaminide', () => ({
  sessions: {
    active: { id: 'other', projectId: 'p1' },
    all: [session],
    projects: [{ id: 'p1', folderPath: 'C:/work' }],
    updateSession: vi.fn(async () => undefined),
    setActiveSession: vi.fn(),
  },
}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: {} }))
vi.mock('@kamin/bridge-host/main/ws/kaminide-tab', () => ({ ConnectionManager: {} }))
import type { SessionPairs } from './session-pairs'
import { SessionsBridge } from './sessions-bridge'

function fixture() {
  const live = new Set<string>()
  const tm = {
    getTab: vi.fn((id: string) => (live.has(id) ? { id } : undefined)),
    switchTab: vi.fn(),
    attachDormant: vi.fn(),
    createTab: vi.fn(),
    resumeSession: vi.fn(() => {
      live.add('tab-1')
      return 'tab-1'
    }),
    getConnection: vi.fn(() => undefined),
  }
  const host = {
    getTabManager: () => tm,
    getConfigStore: () => ({
      get: () => ({ serverUrl: 'ws://synthetic', token: 'synthetic' }),
      getDefaultEngine: () => 'claude',
    }),
  }
  const bridge = new SessionsBridge(host as unknown as BridgeHost, vi.fn())
  const priv = bridge as unknown as {
    onActive: (s: unknown, r?: boolean, u?: boolean) => void
    warm: { restore: () => void }
    pairs: SessionPairs
  }
  return { bridge, tm, live, priv }
}

it('a background alias cannot take a chat, and selecting it reveals the existing tab', () => {
  const f = fixture()
  const other = { ...session, id: 'other' }
  f.priv.onActive(other, true)
  f.priv.warm.restore()
  expect(f.priv.pairs.sessions.get('tab-1')).toBe(other.id)
  expect(f.priv.pairs.tabs.has(session.id)).toBe(false)

  f.priv.onActive(session, true)
  expect(f.tm.attachDormant).toHaveBeenCalledWith('tab-1', true)
  expect(f.tm.switchTab).toHaveBeenCalledWith('tab-1')
  expect(f.priv.pairs.sessions.get('tab-1')).toBe(session.id)
  expect(f.priv.pairs.tabs.has(other.id)).toBe(false)
  f.bridge.noteTabClosed('tab-1')
  expect(f.priv.pairs.tabs.size).toBe(0)
})

it('a session on screen beside the active one opens its chat without a switch, and takes none from another', () => {
  const f = fixture()
  f.bridge.showBeside(session.id)
  expect(f.priv.pairs.tabs.get(session.id)).toBe('tab-1')
  expect(f.tm.resumeSession).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ background: true, dormant: true }))
  expect(f.tm.switchTab).not.toHaveBeenCalled()

  const g = fixture()
  g.priv.onActive({ ...session, id: 'other' }, true)
  g.bridge.showBeside(session.id)
  expect(g.priv.pairs.sessions.get('tab-1')).toBe('other')
})

describe('closed tabs stay closed', () => {
  it('warm pool and config re-activation skip a closed session until the user opens it', () => {
    const f = fixture()
    f.priv.warm.restore()
    expect(f.tm.resumeSession).toHaveBeenCalledTimes(1)
    f.live.delete('tab-1')
    f.bridge.noteTabClosed('tab-1')
    f.priv.warm.restore() // runs again after set-config
    f.priv.onActive(session) // set-config re-activation
    expect(f.tm.resumeSession).toHaveBeenCalledTimes(1)
    f.priv.onActive(session, true) // the user opens that session
    expect(f.tm.resumeSession).toHaveBeenCalledTimes(2)
    // It is shown, not started.
    expect(f.tm.resumeSession).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ toRead: true }))
  })
})
