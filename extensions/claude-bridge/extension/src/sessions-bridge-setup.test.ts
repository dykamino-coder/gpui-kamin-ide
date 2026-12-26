//! Before the token is set no session has a chat tab. The page shows the setup form for each
//! of them, so the switch cover of the shell must be lifted all the same.
import { expect, it, vi } from 'vitest'
import type { BridgeHost } from './bridge-host'

const kaminide = vi.hoisted(() => {
  const session = (id: string) => ({ id, projectId: 'p1', open: true, lastOpened: 1, name: id, metadata: {} })
  const all = [session('first'), session('second')]
  const sessions = {
    active: all[0],
    all,
    projects: [{ id: 'p1', folderPath: 'C:/work' }],
    updateSession: vi.fn(async () => undefined),
    setActiveSession: vi.fn(),
    select: (_: unknown) => {},
    onDidChangeActiveSession: (listener: (s: unknown) => void) => {
      sessions.select = listener
      return { dispose() {} }
    },
    onDidChangeSessions: () => ({ dispose() {} }),
  }
  return { sessions }
})
vi.mock('kaminide', () => kaminide)
vi.mock('@kaminide/host-compat', () => ({ ipcMain: {} }))
vi.mock('@kamin/bridge-host/main/ws/kaminide-tab', () => ({ ConnectionManager: {} }))
import { SessionsBridge } from './sessions-bridge'

it('reports the setup form of every session as shown', () => {
  const createTab = vi.fn()
  const host = {
    getTabManager: () => ({ getActiveTabId: () => null, getTab: () => undefined, createTab, resumeSession: createTab }),
    getConfigStore: () => ({ get: () => ({ serverUrl: 'ws://synthetic', token: '' }), getDefaultEngine: () => 'claude' }),
  }
  const bridge = new SessionsBridge(host as unknown as BridgeHost, vi.fn())
  ;(bridge as unknown as { followSessions(): void }).followSessions()
  const { sessions } = kaminide
  for (const next of [sessions.all[1], sessions.all[0]]) {
    sessions.active = next
    sessions.updateSession.mockClear()
    sessions.select(next)
    expect(sessions.updateSession.mock.calls).toEqual([
      [next!.id, { metadata: { bridgeShowing: false } }],
      [next!.id, { metadata: { bridgeShowing: true } }],
    ])
  }
  expect(createTab).not.toHaveBeenCalled()
})
