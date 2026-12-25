import { afterEach, describe, expect, it, vi } from 'vitest'
import { WIRE, WIRE_HEADER } from '@kamin/bridge-client/protocol'

let onSessionsChangedHandler: ((e: { added: any[]; removed: any[]; changed: any[] }) => void) | undefined
const kaminState = vi.hoisted(() => ({
  all: [] as any[],
  deleteSession: vi.fn(),
}))

vi.mock('kaminide', () => ({
  sessions: {
    get all() {
      return kaminState.all
    },
    active: undefined,
    projects: [],
    onDidChangeActiveSession: () => ({ dispose() {} }),
    onDidChangeSessions: (cb: typeof onSessionsChangedHandler) => {
      onSessionsChangedHandler = cb
      return { dispose() {} }
    },
    updateSession: vi.fn(),
    deleteSession: (id: string) => kaminState.deleteSession(id),
  },
}))

vi.mock('@kamin/bridge-host/shim/host-compat', () => ({
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeListener: vi.fn() },
  getDisplayedTab: () => null,
  onDisplayedTabChange: () => () => {},
  setSessionActivateHandler: vi.fn(),
}))

vi.mock('@kamin/bridge-host/main/ws/kaminide-tab', () => ({
  ConnectionManager: class {},
}))

import { SessionsBridge } from './sessions-bridge'

type Answer = { status: number; body?: unknown }

type OpenTab = { kaminId: string; conversationId: string }

function setup(opts: { answer?: Answer; connected?: boolean; openTab?: OpenTab } = {}) {
  onSessionsChangedHandler = undefined
  kaminState.deleteSession.mockReset()
  const answer = opts.answer ?? { status: 200, body: { ok: true } }
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
    answer.body === undefined
      ? new Response('404 Not Found', { status: answer.status })
      : Response.json(answer.body, { status: answer.status }),
  )
  vi.stubGlobal('fetch', fetch)
  const deleteConversationData = vi.fn(async () => ({ ok: true }))
  const removeSavedSession = vi.fn()
  const tabs = new Map<string, { conversationId: string }>()
  if (opts.openTab) tabs.set('tab-open', { conversationId: opts.openTab.conversationId })
  const closeTab = vi.fn((id: string) => void tabs.delete(id))
  const tm = {
    hooks: {} as Record<string, unknown>,
    onTabClosing: undefined as any,
    onDidChangeTabs: () => () => {},
    getActiveTabId: () => null,
    listTabs: () => [...tabs.keys()].map((id) => ({ id })),
    getTab: (id: string) => tabs.get(id),
    getConnection: () => undefined,
    // No chat is connected unless a test says so: the normal state after start.
    getFirstConnection: () => (opts.connected ? { deleteConversationData } : undefined),
    disconnectTab: vi.fn(), closeTab,
  }
  const host = {
    getTabManager: () => tm,
    getConfigStore: () => ({
      onDidChange: () => () => {},
      get: () => ({ token: 'synthetic-token', serverUrl: 'ws://localhost:3456/ws/session' }),
      removeSavedSession,
    }),
  }
  const bridge = new SessionsBridge(host as any, () => {})
  bridge.install()
  if (opts.openTab) (bridge as any).pairs.tabs.set(opts.openTab.kaminId, 'tab-open')
  return { bridge, fetch, deleteConversationData, removeSavedSession, closeTab, disconnectTab: tm.disconnectTab }
}

afterEach(() => vi.unstubAllGlobals())

describe('SessionsBridge explicit conversation deletion', () => {
  it('snapshot diff (e.removed) without explicit delete command never touches server data', () => {
    const { bridge, fetch, removeSavedSession } = setup()
    onSessionsChangedHandler!({
      added: [],
      changed: [],
      removed: [
        {
          id: 'kamin-removed',
          name: 'Dropped from snapshot',
          metadata: { bridge: { conversationId: 'conv-keep', engine: 'claude' } },
        },
      ],
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(removeSavedSession).not.toHaveBeenCalled()
    expect(kaminState.deleteSession).not.toHaveBeenCalled()
    bridge.dispose()
  })

  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: deletes on the server by token with no chat connected, then removes saved entry and KaminIDE session',
    async (engine) => {
      const order: string[] = []
      const { bridge, fetch, removeSavedSession } = setup()
      fetch.mockImplementation(async (url: string) => {
        if (url.includes('/api/conversations/')) order.push('server')
        return Response.json({ ok: true })
      })
      removeSavedSession.mockImplementation(() => order.push('saved'))
      kaminState.deleteSession.mockImplementation(() => order.push('kamin'))
      kaminState.all = [
        {
          id: `kamin-${engine}`,
          name: `Saved ${engine}`,
          metadata: { bridge: { conversationId: `conv-${engine}`, engine } },
        },
      ]

      const res = await bridge.deleteSession(`kamin-${engine}`)
      expect(res).toEqual({ ok: true })
      expect(fetch.mock.calls[0]).toEqual([
        `http://127.0.0.1:3456/api/conversations/conv-${engine}`,
        expect.objectContaining({ method: 'DELETE', headers: { [WIRE_HEADER]: String(WIRE.http), Authorization: 'Bearer synthetic-token' } }),
      ])
      // The other request is the conversation's statistics, after the confirmation.
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        `http://127.0.0.1:3456/api/conversations/conv-${engine}`,
        `http://127.0.0.1:3456/api/dashboard/sessions/conv-${engine}?rmFile=1`,
      ])
      expect(removeSavedSession).toHaveBeenCalledExactlyOnceWith(`conv-${engine}`)
      expect(kaminState.deleteSession).toHaveBeenCalledExactlyOnceWith(`kamin-${engine}`)
      expect(order).toEqual(['server', 'saved', 'kamin'])
      bridge.dispose()
    },
  )

  it('keeps local saved entry and KaminIDE session when the server refuses or cannot be reached', async () => {
    kaminState.all = [
      { id: 'kamin-fail', name: 'Keep me', metadata: { bridge: { conversationId: 'conv-fail', engine: 'codex' } } },
    ]
    const refused = setup({ answer: { status: 409, body: { error: 'Engine cleanup failed' } } })
    expect(await refused.bridge.deleteSession('kamin-fail')).toEqual({ ok: false, error: 'Engine cleanup failed' })
    expect(refused.removeSavedSession).not.toHaveBeenCalled()
    expect(kaminState.deleteSession).not.toHaveBeenCalled()
    refused.bridge.dispose()

    const offline = setup()
    offline.fetch.mockRejectedValue(new TypeError('fetch failed'))
    expect(await offline.bridge.deleteSession('kamin-fail')).toEqual({
      ok: false,
      error: 'The Bridge server could not be reached; the conversation was not deleted.',
    })
    expect(offline.removeSavedSession).not.toHaveBeenCalled()
    expect(kaminState.deleteSession).not.toHaveBeenCalled()
    offline.bridge.dispose()
  })

  it('refuses an id that names no KaminIDE session and no tab, deleting nothing', async () => {
    kaminState.all = []
    const { bridge, fetch, removeSavedSession } = setup()
    expect(await bridge.deleteSession('kamin-unknown')).toEqual({
      ok: false,
      error: 'This conversation no longer exists.',
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(removeSavedSession).not.toHaveBeenCalled()
    expect(kaminState.deleteSession).not.toHaveBeenCalled()
    bridge.dispose()
  })

  it('on a server without the deletion route, deletes through a connected chat or says why it cannot', async () => {
    kaminState.all = [
      { id: 'kamin-old', name: 'Old server', metadata: { bridge: { conversationId: 'conv-old', engine: 'claude' } } },
    ]
    const connected = setup({ answer: { status: 404 }, connected: true })
    expect(await connected.bridge.deleteSession('kamin-old')).toEqual({ ok: true })
    expect(connected.deleteConversationData).toHaveBeenCalledExactlyOnceWith('conv-old')
    connected.bridge.dispose()

    const alone = setup({ answer: { status: 404 } })
    expect(await alone.bridge.deleteSession('kamin-old')).toEqual({
      ok: false,
      error: 'This Bridge server deletes only from an open chat; open one or update the server.',
    })
    expect(kaminState.deleteSession).not.toHaveBeenCalled()
    alone.bridge.dispose()
  })

  it('deletes the chat the user is in: ends its session first, then deletes on the server', async () => {
    kaminState.all = [
      { id: 'kamin-open', name: 'Open chat', metadata: { bridge: { conversationId: 'conv-open', engine: 'claude' } } },
    ]
    const open = setup({ openTab: { kaminId: 'kamin-open', conversationId: 'conv-open' } })
    expect(await open.bridge.deleteSession('kamin-open')).toEqual({ ok: true })
    expect(open.disconnectTab).toHaveBeenCalledBefore(open.fetch)
    expect(open.fetch).toHaveBeenCalledBefore(open.closeTab)
    expect(open.closeTab).toHaveBeenCalledWith('tab-open')
    expect(kaminState.deleteSession).toHaveBeenCalledExactlyOnceWith('kamin-open')
    open.bridge.dispose()
  })

  it('keeps the tab for a retry after refusal and closes it only on confirmation', async () => {
    const openTab = { kaminId: 'retry', conversationId: 'conv-retry' }
    kaminState.all = [{ id: openTab.kaminId, name: 'Retry' }]
    const { bridge, fetch, closeTab, disconnectTab, removeSavedSession } = setup({ openTab })
    fetch.mockResolvedValueOnce(Response.json({ error: 'busy' }, { status: 409 }))
    expect(await bridge.deleteSession('retry')).toEqual({ ok: false, error: 'busy' })
    expect(disconnectTab).toHaveBeenCalledExactlyOnceWith('tab-open', 'delete')
    expect(closeTab).not.toHaveBeenCalled()
    expect(removeSavedSession).not.toHaveBeenCalled()
    expect(kaminState.deleteSession).not.toHaveBeenCalled()
    expect(await bridge.deleteSession('retry')).toEqual({ ok: true })
    // Two deletions; only the confirmed one is followed by the statistics request.
    expect(fetch.mock.calls.map(([url]) => url.replace(/^.*\/api\//, ''))).toEqual([
      'conversations/conv-retry',
      'conversations/conv-retry',
      'dashboard/sessions/conv-retry?rmFile=1',
    ])
    expect(closeTab).toHaveBeenCalledExactlyOnceWith('tab-open')
    expect(removeSavedSession).toHaveBeenCalledExactlyOnceWith('conv-retry')
    bridge.dispose()
  })

  it('keeps a replacement conversation bound to the same session during DELETE', async () => {
    const metadata = { bridge: { conversationId: 'before' } }
    kaminState.all = [{ id: 'changed', metadata }]
    const { bridge, fetch, removeSavedSession } = setup()
    fetch.mockImplementation(async () => {
      metadata.bridge.conversationId = 'after'
      return Response.json({ ok: true })
    })
    expect(await bridge.deleteSession('changed')).toEqual({ ok: true })
    expect(removeSavedSession).toHaveBeenCalledExactlyOnceWith('before')
    expect(kaminState.deleteSession).not.toHaveBeenCalled()
    bridge.dispose()
  })

  it('drops an entry whose server copy is already gone; keeps one the server refuses', async () => {
    kaminState.all = [
      { id: 'kamin-gone', name: 'Gone', metadata: { bridge: { conversationId: 'conv-gone', engine: 'codex' } } },
    ]
    const notFound = { error: 'Conversation not found in caller token namespace', code: 'not-found' }
    const gone = setup({ answer: { status: 404, body: notFound } })
    expect(await gone.bridge.deleteSession('kamin-gone')).toEqual({ ok: true })
    expect(gone.removeSavedSession).toHaveBeenCalledExactlyOnceWith('conv-gone')
    expect(kaminState.deleteSession).toHaveBeenCalledExactlyOnceWith('kamin-gone')
    gone.bridge.dispose()

    const active = setup({ answer: { status: 409, body: { error: 'close the chat', code: 'active' } } })
    expect(await active.bridge.deleteSession('kamin-gone')).toEqual({ ok: false, error: 'close the chat' })
    expect(kaminState.deleteSession).not.toHaveBeenCalled()
    active.bridge.dispose()
  })
})
