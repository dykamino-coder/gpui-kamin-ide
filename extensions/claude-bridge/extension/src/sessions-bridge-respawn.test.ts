import { connections } from './fake-connection.test-support'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushStateWrites } from '@kamin/bridge-host/state-writer'
import type { BridgeHost } from './bridge-host'
const fixture = vi.hoisted(() => ({
  files: new Map<string, string>(),
  active: undefined as any,
  sessions: [] as any[],
  onActive: undefined as undefined | ((session: any) => void),
  onSessions: [] as Array<(event: any) => void>,
}))
vi.mock('fs', () => ({
  default: {
    appendFileSync: vi.fn(),
    mkdirSync: vi.fn(),
    readFileSync: (file: string) => {
      if (!fixture.files.has(file)) throw Error('ENOENT')
      return fixture.files.get(file)
    },
  },
}))
vi.mock('@kamin/bridge-host/state-writer', async original => ({
  ...await original<typeof import('@kamin/bridge-host/state-writer')>(),
  replaceFile: async (file: string, parts: AsyncIterable<string>) => {
    let data = ''
    for await (const part of parts) data += part
    fixture.files.set(file, data)
  },
}))
vi.mock('kaminide', () => ({
  sessions: {
    get active() { return fixture.active },
    get all() { return fixture.sessions },
    projects: [{ id: 'p', folderPath: '/project' }],
    updateSession: vi.fn(),
    setActiveSession: vi.fn(),
    onDidChangeActiveSession: (listener: (session: any) => void) => {
      fixture.onActive = listener
      return { dispose() {} }
    },
    onDidChangeSessions: (listener: (event: any) => void) => {
      fixture.onSessions.push(listener)
      return { dispose() {} }
    },
  },
}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { removeListener: vi.fn(), on: vi.fn() } }))
import { TabManager } from '@kamin/bridge-host/main/tab-manager'
import { syncUserData } from '@kamin/bridge-host/main/sync/sync-client'
import { SessionsBridge } from './sessions-bridge'
const cfg = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }
const bridges: SessionsBridge[] = []
function child(generation: number, token = cfg.token) {
  vi.stubEnv('KAMIN_EXTHOST_GENERATION', String(generation))
  const send = vi.fn()
  const tm = new TabManager({ isDestroyed: () => false, webContents: { send } } as any)
  const host = { getTabManager: () => tm, waitingChats: () => [], setReplayedTabResolver: vi.fn(), getConfigStore: () => ({ onDidChange: () => () => {}, get: () => ({ ...cfg, token }), getDefaultEngine: () => 'claude' }),
    catchUpSink: () => (channel: string, ...args: unknown[]) => send(channel, ...args),
    byChat: (views: unknown[]) => [[undefined, views]], runResync: (_views: unknown[], produce: (to: (channel: string, ...args: unknown[]) => void) => void) => produce((channel, ...args) => send(channel, ...args)),
    openQuestions: () => [{ kind: 'event', channel: 'ask-user-question', args: ['waiting-tab', { requestId: 'q' }] }] }
  const bridge = new SessionsBridge(host as unknown as BridgeHost, vi.fn(), '/synthetic-storage')
  bridge.install()
  bridges.push(bridge)
  return { tm, bridge, send }
}
beforeEach(() => {
  connections.connecting = true
  vi.useFakeTimers()
  fixture.files.clear()
  fixture.sessions = [
    {
      id: 'native-a',
      projectId: 'p',
      name: 'A',
      open: true,
      metadata: { bridge: { conversationId: 'conversation-a', engine: 'claude' } },
    },
  ]
  fixture.active = fixture.sessions[0]
  fixture.onActive = undefined
  fixture.onSessions = []
  vi.mocked(syncUserData).mockClear()
})
afterEach(async () => {
  await flushStateWrites()
  for (const bridge of bridges.splice(0)) bridge.dispose()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})
describe('native chat reconnect after a cold app restart', () => {
  it.each([false, true])('publishes the native binding after allocating the tab (resume=%s)', async resumed => {
    if (!resumed) fixture.sessions[0].metadata = {}
    const { tm, send } = child(1)
    await Promise.resolve()
    const id = tm.getActiveTabId()
    expect(id).toBeTruthy()
    expect(id).not.toBe('native-a')
    const binding = { id, nativeSessionId: 'native-a' }
    expect(tm.listTabs()[0]).toMatchObject(binding)
    const last = send.mock.calls.filter(([channel]) => channel === 'tab:list-changed').at(-1)
    expect(last?.[1]?.[0]).toMatchObject(binding)
  })

  it('calls a chat in every page as the program calls it, from the first list and after a rename', async () => {
    fixture.sessions = [{ ...fixture.sessions[0], name: 'Session 1', metadata: {} }]
    fixture.active = fixture.sessions[0]
    const { tm, send } = child(1)
    const names = () => send.mock.calls.splice(0).flatMap(([channel, told]) => channel === 'tab:list-changed' ? [told[0]?.name] : channel === 'tab:created' ? [told.name] : [])
    await Promise.resolve()
    const first = names()
    expect(first.length).toBeGreaterThan(0)
    expect(first.filter(name => name !== 'Session 1')).toEqual([])
    expect(tm.nativeName(tm.getActiveTabId()!)).toBe('Session 1')
    const change = async (patch: object) => {
      fixture.sessions = [{ ...fixture.sessions[0], ...patch }]
      for (const tell of fixture.onSessions) tell({ added: [], removed: [], changed: fixture.sessions })
      await Promise.resolve()
      return names()
    }
    // F2, or the title the CLI gave the chat.
    expect(await change({ name: 'Harbour' })).toEqual(['Harbour'])
    expect(await change({ lastOpened: 5 })).toEqual([])
  })

  it.each(['claude', 'codex', 'antigravity'])('%s resumes the selected chat and wakes a background chat only when selected', (engine) => {
    fixture.sessions[0].metadata.bridge.engine = engine
    const background = {
      ...fixture.sessions[0],
      id: 'native-b',
      metadata: { bridge: { conversationId: 'conversation-b', engine } },
    }
    fixture.sessions.push(background)
    const { tm } = child(1)
    const selected = tm.getActiveTabId()!
    expect(tm.getConnection(selected)!.connect).toHaveBeenCalledTimes(1)
    expect(tm.isDormant(selected)).toBe(false)
    expect(tm.getTab(selected)?.conversationId).toBe('conversation-a')
    expect(tm.getConnection(selected)?.getEngine()).toBe(engine)
    vi.advanceTimersByTime(4000)
    const other = tm.listTabs().find((tab) => tab.conversationId === 'conversation-b')!.id
    expect(tm.isDormant(other)).toBe(true)
    expect(tm.getConnection(other)!.connect).not.toHaveBeenCalled()
    fixture.active = background
    fixture.onActive!(background)
    expect(tm.getActiveTabId()).toBe(other)
    expect(tm.isDormant(other)).toBe(false)
    expect(tm.getConnection(other)!.connect).toHaveBeenCalledTimes(1)
    fixture.onActive!(background)
    expect(tm.getConnection(other)!.connect).toHaveBeenCalledTimes(1)
    expect(tm.getConnection(selected)!.connect).toHaveBeenCalledTimes(1)
  })
  it('does not attach a restored chat without credentials', async () => {
    const { tm } = child(1, '')
    expect(tm.size).toBe(0)
  })
})
describe('BR-04 native child respawn', () => {
  it('restores stable IDs and the selected tab without native active state or another data sync', async () => {
    const first = child(1)
    const nativeId = first.tm.getActiveTabId()!
    const selected = first.tm.resumeSession({
      ...cfg,
      cwd: '/other',
      conversationId: 'conversation-b',
      engine: 'codex',
    })
    const identities = first.tm.listTabs().map(({ id, label, createdAt }) => ({ id, label, createdAt }))
    first.bridge.dispose() // child dies; the parent and retained frames survive
    await flushStateWrites()
    fixture.active = undefined
    vi.mocked(syncUserData).mockClear()
    const second = child(2)
    expect(second.tm.listTabs().map(({ id, label, createdAt }) => ({ id, label, createdAt }))).toEqual(identities)
    expect(second.tm.getActiveTabId()).toBe(selected)
    expect(second.tm.getConnection(selected)!.connect).toHaveBeenCalledTimes(1)
    expect(second.tm.getConnection(nativeId)!.connect).not.toHaveBeenCalled()
    expect(syncUserData).not.toHaveBeenCalled()
    expect(second.tm.getTab(selected)?.conversationId).toBe('conversation-b')
    expect(second.tm.getConnection(selected)?.getEngine()).toBe('codex')
    // Revealing Chat after the respawn catches that view up: list, switch, replay.
    const switches = second.tm.getConnection(selected)!.connect
    second.bridge.resyncActive([{} as never])
    vi.advanceTimersByTime(300)
    expect(second.send).toHaveBeenCalledWith('tab:switched', selected, expect.any(Number), expect.anything())
    expect(switches).toHaveBeenCalledTimes(1) // nothing switched or reconnected again
    expect(second.send).toHaveBeenCalledWith(
      'tab:list-changed',
      expect.arrayContaining([expect.objectContaining({ id: selected, status: 'connecting' })]),
      expect.any(Number),
      2, // the child's generation: a page that stayed takes this list after the dead child's
    )
    expect(second.tm.getConnection(selected)!.replayJsonlToRenderer).toHaveBeenCalledTimes(1)
    // ...and the question cards still waiting for an answer.
    expect(second.send).toHaveBeenCalledWith('ask-user-question', 'waiting-tab', { requestId: 'q' })
    // A second death must preserve the same identity again.
    second.bridge.dispose()
    await flushStateWrites()
    const third = child(3)
    expect(third.tm.getActiveTabId()).toBe(selected)
    expect(third.tm.listTabs().map((t) => t.id)).toEqual([nativeId, selected])
  })
  it('reattaches the native session mapping and honours its current selection', async () => {
    const first = child(1),
      selected = first.tm.getActiveTabId()!
    first.bridge.dispose()
    await flushStateWrites()
    const second = child(2)
    expect(second.tm.getActiveTabId()).toBe(selected)
    expect(second.tm.size).toBe(1)
    expect(second.tm.isDormant(selected)).toBe(false)
    expect(second.tm.getConnection(selected)!.connect).toHaveBeenCalledTimes(1)
  })
  it('preserves a direct Bridge selection when the native sidebar selection has not changed', async () => {
    const first = child(1)
    const selected = first.tm.resumeSession({ ...cfg, conversationId: 'direct-conversation' })
    first.bridge.dispose()
    await flushStateWrites()
    expect(child(2).tm.getActiveTabId()).toBe(selected)
  })
  it('honours a native selection changed while the child was down', async () => {
    const first = child(1)
    const nativeB = {
      ...fixture.sessions[0],
      id: 'native-b',
      metadata: { bridge: { conversationId: 'conversation-b' } },
    }
    fixture.sessions.push(nativeB)
    vi.advanceTimersByTime(4000)
    const selected = first.tm.listTabs().find((t) => t.conversationId === 'conversation-b')!.id
    first.bridge.dispose()
    await flushStateWrites()
    fixture.active = nativeB
    const second = child(2)
    expect(second.tm.getActiveTabId()).toBe(selected)
    expect(second.tm.size).toBe(2)
    expect(second.tm.isDormant(selected)).toBe(false)
    expect(second.tm.getConnection(selected)!.connect).toHaveBeenCalledTimes(1)
  })
  it('connects a dormant chat selected through a second native row during restart', async () => {
    const b = { ...fixture.active, id: 'native-b', metadata: { bridge: { conversationId: 'conversation-b' } } }
    const alias = { ...b, id: 'native-alias' }
    fixture.sessions.push(b, alias)
    const first = child(1)
    vi.advanceTimersByTime(4000)
    const tab = first.tm.listTabs().find(t => t.conversationId === 'conversation-b')!
    first.bridge.dispose()
    await flushStateWrites()
    fixture.active = alias
    const second = child(2)
    expect(second.tm.size).toBe(2)
    expect(second.tm.getActiveTabId()).toBe(tab.id)
    expect(second.tm.getConnection(tab.id)!.connect).toHaveBeenCalledTimes(1)
  })

  it('does not revive a disconnected native session', async () => {
    const first = child(1),
      closed = first.tm.getActiveTabId()!
    first.bridge.dispose()
    await flushStateWrites()
    fixture.active = undefined
    fixture.sessions[0].open = false
    const second = child(2)
    expect(second.tm.getTab(closed)).toBeUndefined()
    expect(second.tm.getActiveTabId()).toBeNull()
  })

  it('does not restore another credential scope or a cold app start', async () => {
    const first = child(1),
      oldId = first.tm.getActiveTabId()
    first.bridge.dispose()
    await flushStateWrites()
    const otherScope = child(2, 'other-synthetic-token')
    expect(otherScope.tm.getActiveTabId()).not.toBe(oldId)
    otherScope.bridge.dispose()
    await flushStateWrites()
    const cold = child(1)
    expect(cold.tm.getActiveTabId()).not.toBe(oldId)
    expect([...fixture.files.values()].join('')).not.toContain(cfg.token)
  })
})

describe('BR-05A warm pool after a respawn', () => {
  it('reserves the four background slots for distinct chats even with legacy aliases', async () => {
    for (const [i, id] of ['a', 'b', 'b', 'b', 'c', 'd', 'e', 'f'].entries()) {
      fixture.sessions.push({
        ...fixture.active, id: `row-${i}`, lastOpened: 100 - i,
        metadata: { bridge: { conversationId: `conversation-${id}` } },
      })
    }
    const { tm } = child(1)
    vi.advanceTimersByTime(4000)
    expect(tm.listTabs().map(t => t.conversationId)).toEqual(['a', 'b', 'c', 'd', 'e'].map(id => `conversation-${id}`))
    for (const tab of tm.listTabs().slice(1)) {
      expect(tm.isDormant(tab.id)).toBe(true)
      expect(tm.getConnection(tab.id)!.connect).not.toHaveBeenCalled()
    }
  })

  it('restores the tab set without growing it or reviving a closed session', async () => {
    for (const n of ['b', 'c', 'd', 'e', 'f', 'g']) {
      fixture.sessions.push({
        id: `native-${n}`,
        projectId: 'p',
        name: n.toUpperCase(),
        open: true,
        lastOpened: n.charCodeAt(0),
        metadata: { bridge: { conversationId: `conversation-${n}` } },
      })
    }
    const first = child(1)
    vi.advanceTimersByTime(4000) // cold start: active tab + WARM_POOL_MAX warm tabs
    expect(first.tm.size).toBe(5)
    const closed = first.tm.listTabs().find((t) => t.conversationId !== 'conversation-a')!
    first.tm.closeTab(closed.id) // the user closes a warm tab; its native session stays open
    const kept = first.tm.listTabs().map((t) => t.id)
    first.bridge.dispose()
    await flushStateWrites()
    const second = child(2)
    vi.advanceTimersByTime(30_000)
    expect(second.tm.listTabs().map((t) => t.id)).toEqual(kept)
    expect(second.tm.listTabs().some((t) => t.conversationId === closed.conversationId)).toBe(false)
  })
})

it('continues tab ids and page lineage only across parents of the same shell', async () => {
  vi.stubEnv('KAMIN_SHELL_RUN', 'one')
  const first = child(3)
  const id = first.tm.getActiveTabId()
  await flushStateWrites()
  vi.stubEnv('KAMIN_PARENT_EPOCH', '1')
  const next = child(1)
  expect(next.tm.getActiveTabId()).toBe(id)
  expect(next.bridge.pageLineage).toBe(first.bridge.pageLineage)
  await flushStateWrites()
  vi.stubEnv('KAMIN_SHELL_RUN', 'two')
  vi.stubEnv('KAMIN_PARENT_EPOCH', '2')
  const cold = child(1)
  expect(cold.tm.getActiveTabId()).not.toBe(id)
  expect(cold.bridge.pageLineage).not.toBe(first.bridge.pageLineage)
})
