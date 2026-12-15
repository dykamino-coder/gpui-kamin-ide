import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BridgeHost } from './bridge-host'

// A KaminIDE session's chat runs on the engine stored in metadata.bridge.engine;
// a brand-new session takes a pending "open a GPT chat" pick or the main agent.

const k = vi.hoisted(() => ({
  active: undefined as { id: string; projectId: string } | undefined,
  onCreate: null as null | ((s: { id: string; projectId: string; metadata?: Record<string, unknown> }) => void),
  updateSession: vi.fn(async () => undefined),
  setActiveSession: vi.fn(),
  createSession: vi.fn(),
}))
vi.mock('kaminide', () => ({
  sessions: {
    get active() { return k.active },
    projects: [{ id: 'p1', folderPath: 'C:/work' }],
    updateSession: k.updateSession,
    setActiveSession: k.setActiveSession,
    createSession: k.createSession,
  },
}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: {} }))
// The server's registry as the connection last heard it (agent:preferences).
vi.mock('./main/ws/connection-manager', () => ({ ConnectionManager: { engines: [{ id: 'claude' }, { id: 'codex' }, { id: 'antigravity' }] } }))
import { SessionsBridge } from './sessions-bridge'
import { ConnectionManager } from './main/ws/connection-manager'
import { agentForNewChat, bridgeMetaFor, readBridgeMeta } from './agent-session'

function fixture(defaultEngine: 'claude' | 'codex' = 'claude') {
  const tm = {
    getTab: vi.fn(() => undefined),
    switchTab: vi.fn(),
    createTab: vi.fn(() => 'tab-new'),
    resumeSession: vi.fn(() => 'tab-resumed'),
  }
  const host = {
    getTabManager: () => tm,
    getConfigStore: () => ({ get: () => ({ serverUrl: 'ws://synthetic', token: 'synthetic' }), getDefaultEngine: () => defaultEngine }),
  }
  const bridge = new SessionsBridge(host as unknown as BridgeHost, vi.fn())
  const onActive = (s: unknown) => (bridge as unknown as { onActive: (s: unknown) => void }).onActive(s)
  return { bridge, tm, onActive }
}

beforeEach(() => {
  k.active = { id: 'current', projectId: 'p1' }
  k.updateSession.mockClear()
  k.setActiveSession.mockClear()
  k.createSession.mockReset()
})

describe('sessions bridge: chat engine per KaminIDE session', () => {
  it('a GPT pick opens a new session whose chat starts on codex with that model', async () => {
    const f = fixture('claude')
    // The host activates the new session before its metadata is written.
    k.createSession.mockImplementation(async (opts: { projectId?: string }) => {
      const s = { id: 'fresh', projectId: opts.projectId ?? 'p1', lastOpened: 0, createdAt: 0, name: 'New' }
      f.onActive(s)
      return s
    })
    await f.bridge.openAgentChat('codex', 'gpt-5.5')
    expect(k.createSession).toHaveBeenCalledWith({ projectId: 'p1' })
    expect(f.tm.createTab).toHaveBeenCalledWith({ serverUrl: 'ws://synthetic', token: 'synthetic', cwd: 'C:/work', engine: 'codex', model: 'gpt-5.5' }, { workspacePermission: undefined, permissionSelection: undefined })
    expect(k.updateSession).toHaveBeenCalledWith('fresh', { metadata: { bridge: { conversationId: null, cwd: null, engine: 'codex', model: 'gpt-5.5' } } })
    expect(k.setActiveSession).toHaveBeenCalledWith('fresh')
  })

  it('W36: opens a chat on an engine the server registers even when this build never knew it', async () => {
    const registry = ConnectionManager.engines
    ;(ConnectionManager as { engines: unknown }).engines = [...registry, { id: 'nova' }]
    try {
      k.createSession.mockResolvedValueOnce({ id: 's-nova' })
      const f = fixture()
      await f.bridge.openAgentChat('nova', '')
      expect(k.updateSession).toHaveBeenCalledWith('s-nova', { metadata: { bridge: { conversationId: null, cwd: null, engine: 'nova' } } })
    } finally {
      ;(ConnectionManager as { engines: unknown }).engines = registry
    }
  })

  it('ignores an engine the server does not register', async () => {
    const f = fixture()
    await f.bridge.openAgentChat('gemini', 'x')
    await f.bridge.openAgentChat('Not an engine', 'x')
    expect(k.createSession).not.toHaveBeenCalled()
  })

  it('a new session without a stored engine opens on the main agent', () => {
    const f = fixture('codex')
    f.onActive({ id: 's1', projectId: 'p1', metadata: {} })
    expect(f.tm.createTab).toHaveBeenCalledWith({ serverUrl: 'ws://synthetic', token: 'synthetic', cwd: 'C:/work', engine: 'codex' }, { workspacePermission: undefined, permissionSelection: undefined })
  })

  it('restores the last engine of an unsent draft even when only the engine changed', () => {
    const f = fixture()
    const tab = { engine: 'codex', model: 'custom', effort: 'low' }
    f.tm.getTab.mockReturnValue(tab as never)
    f.onActive({ id: 'draft', projectId: 'p1' })
    const patch = (index: number) => (k.updateSession.mock.calls[index] as unknown[])[1] as { metadata: Record<string, unknown> }
    expect(patch(0).metadata).toMatchObject({ bridgeEngine: 'codex', bridgeModel: 'custom', bridgeEffort: 'low' })
    tab.engine = 'antigravity'
    const bridge = f.bridge as unknown as { rememberChoice(id: string): void }
    bridge.rememberChoice('tab-new')
    const { metadata } = patch(1)
    for (const initial of [undefined, { engine: 'codex', model: 'original' }]) {
      const reopened = fixture()
      reopened.onActive({ id: 'draft', projectId: 'p1', metadata: { ...metadata, bridge: initial } })
      expect(reopened.tm.createTab).toHaveBeenCalledWith(expect.objectContaining(tab), expect.anything())
    }
  })

  it('a session with a conversation resumes with its stored engine as a hint', () => {
    const f = fixture('claude')
    f.onActive({ id: 's2', projectId: 'p1', name: 'GPT chat', metadata: { bridgeEngine: 'antigravity', bridge: { conversationId: 'conv-1', engine: 'codex' } } })
    expect(f.tm.resumeSession).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'conv-1', engine: 'codex' }), { workspacePermission: undefined, permissionSelection: undefined })
    expect(f.tm.createTab).not.toHaveBeenCalled()
  })

  it('reopens a chat on its remembered model and effort, as the browser host does', () => {
    const f = fixture('claude')
    f.onActive({ id: 's3', projectId: 'p1', name: 'Chat', metadata: { bridge: { conversationId: 'conv-3', engine: 'claude' },
      bridgeModel: 'claude-opus-4-7', bridgeEffort: 'high' } })
    expect(f.tm.resumeSession).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'conv-3', model: 'claude-opus-4-7', effort: 'high' }), expect.anything())
  })

  it("reopens a chat in its own folder, not in the IDE project it was filed under", () => {
    const f = fixture('claude')
    // Opened in a folder that is no IDE project: the session sits in project p1.
    f.onActive({ id: 's6', projectId: 'p1', metadata: { bridge: { conversationId: 'conv-6', cwd: 'C:/work/corpus' } } })
    expect(f.tm.resumeSession).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'conv-6', cwd: 'C:/work/corpus' }), expect.anything())
  })

  it('reopens a chat without a remembered folder in its IDE project', () => {
    const f = fixture('claude')
    f.onActive({ id: 's7', projectId: 'p1', metadata: { bridge: { conversationId: 'conv-7', cwd: null } } })
    f.onActive({ id: 's8', projectId: 'p1', metadata: { bridge: { conversationId: 'conv-8', cwd: '' } } })
    expect(f.tm.resumeSession).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'conv-7', cwd: 'C:/work' }), expect.anything())
    expect(f.tm.resumeSession).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'conv-8', cwd: 'C:/work' }), expect.anything())
  })

  it('ignores a malformed remembered model or effort', () => {
    const f = fixture('claude')
    f.onActive({ id: 's4', projectId: 'p1', metadata: { bridge: { conversationId: 'conv-4' }, bridgeModel: 5, bridgeEffort: 'x'.repeat(300) } })
    const config = (f.tm.resumeSession.mock.calls[0] as unknown[])[0] as Record<string, unknown>
    expect('model' in config || 'effort' in config).toBe(false)
  })

  it('keeps the model and effort a chat runs with on its session, once per change', () => {
    const f = fixture('claude')
    const tab = { engine: 'claude', model: 'claude-sonnet-4-6', effort: 'medium' }
    f.tm.getTab.mockImplementation(((id: string) => (id === 'tab-resumed' ? tab : undefined)) as never)
    f.onActive({ id: 's5', projectId: 'p1', metadata: { bridge: { conversationId: 'conv-5' } } })
    expect(k.updateSession).toHaveBeenLastCalledWith('s5', { metadata: { bridgeEngine: 'claude', bridgeModel: 'claude-sonnet-4-6', bridgeEffort: 'medium' } })
    const remember = (id: string) => (f.bridge as unknown as { rememberChoice: (id: string) => void }).rememberChoice(id)
    k.updateSession.mockClear()
    remember('tab-resumed')
    expect(k.updateSession).not.toHaveBeenCalled()
    Object.assign(tab, { model: undefined, effort: undefined })
    remember('tab-resumed')
    expect(k.updateSession).toHaveBeenCalledWith('s5', { metadata: { bridgeEngine: 'claude', bridgeModel: null, bridgeEffort: null } })
    tab.model = 'claude-sonnet-4-6'
    tab.effort = 'high'
    remember('tab-resumed')
    expect(k.updateSession).toHaveBeenCalledWith('s5', { metadata: { bridgeEngine: 'claude', bridgeModel: 'claude-sonnet-4-6', bridgeEffort: 'high' } })
  })
})

describe('agent-session metadata helpers', () => {
  it('reads only well-formed fields', () => {
    expect(readBridgeMeta({ bridge: { conversationId: 'c', engine: 'codex', model: 'gpt-5.5' } }))
      .toEqual({ conversationId: 'c', cwd: null, engine: 'codex', model: 'gpt-5.5' })
    expect(readBridgeMeta({ bridge: { engine: 'Not an engine', model: 5 } })).toEqual({ conversationId: null, cwd: null })
    // An engine newer than this build is kept as the hint; the server decides (W36).
    expect(readBridgeMeta({ bridge: { engine: 'gemini' } })).toEqual({ conversationId: null, cwd: null, engine: 'gemini' })
    expect(readBridgeMeta({})).toBeNull()
  })

  it('prefers the stored engine, then the pending pick, then the main agent', () => {
    expect(agentForNewChat({ engine: 'claude' }, { engine: 'codex' }, 'codex')).toEqual({ engine: 'claude' })
    expect(agentForNewChat(null, { engine: 'codex', model: 'gpt-5.5' }, 'claude')).toEqual({ engine: 'codex', model: 'gpt-5.5' })
    expect(agentForNewChat(null, null, 'codex')).toEqual({ engine: 'codex' })
  })

  it('keeps the engine when the conversation id is written back', () => {
    expect(bridgeMetaFor('c', 'C:/work', 'codex')).toEqual({ conversationId: 'c', cwd: 'C:/work', engine: 'codex' })
    expect(bridgeMetaFor(null, null, undefined)).toEqual({ conversationId: null, cwd: null })
  })
})
