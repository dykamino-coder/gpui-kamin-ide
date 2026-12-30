import { afterEach, describe, expect, it, vi } from 'vitest'

// A chat's agent (Claude / ChatGPT via codex) on the client: the engine rides
// session:create, the server's answer sticks to the tab, the GPT model the user
// picked is applied once, and the engine-level replies reach the webview.

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { ConnectionManager } from './kaminide-tab'
import { handleTabFrame as handleServerMessage } from '@kamin/bridge-client/host/tab-frame-host'
import type { HandlerCtx } from '@kamin/bridge-client/host/server-frame-types'
import type { ConnectionConfig } from '../../shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'
import { TabHooks } from '@kamin/bridge-client/host/tab-hooks'
const tabHooks = new TabHooks()

const managers: ConnectionManager[] = []

function manager(config: Partial<ConnectionConfig>, stored?: string) {
  const sent: Array<{ channel: string; args: unknown[] }> = []
  const window = { webContents: { send: (channel: string, ...args: unknown[]) => sent.push({ channel, args }) } }
  const m = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic', ...config } as ConnectionConfig,
    window as unknown as BrowserWindow, 'tab', stored, undefined, undefined, tabHooks)
  managers.push(m)
  const frames: Array<Record<string, unknown>> = []
  const socket = {
    readyState: 1, bufferedAmount: 0,
    send: (frame: string) => frames.push(JSON.parse(frame)),
    removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn(), terminate: vi.fn(),
  }
  const internal = m as any
  internal.session.link.adopt(socket)
  return { m, internal, frames, socket, sent }
}

afterEach(() => {
  for (const m of managers.splice(0)) m.disconnect({ endSession: true })
  tabHooks.onAgentPreferences = null
})

describe('agent engine on the client connection', () => {
  it.each([undefined, '00000000-0000-4000-8000-000000000001'])('rev59-11: restores effort in the initial CLI launch frame (%s)', async stored => {
    const f = manager({ effort: 'high' } as Partial<ConnectionConfig>, stored)
    await f.internal.session.start.begin(f.socket)
    expect(f.frames[0]).toMatchObject({ effort: 'high' })
  })
  it('sends the engine of a new chat and keeps older clients engine-less', async () => {
    const codex = manager({ engine: 'codex' })
    await codex.internal.session.start.begin(codex.socket)
    expect(codex.frames[0]).toMatchObject({ type: 'session:create', engine: 'codex' })

    const plain = manager({})
    await plain.internal.session.start.begin(plain.socket)
    expect(plain.frames[0]!.type).toBe('session:create')
    expect(plain.frames[0]).not.toHaveProperty('engine')
    expect(plain.m.getEngine()).toBe('claude')
  })

  // A resume reports it in session:config-ready (connection-config-pending.test.ts).
  it('reports hook snapshot sync on create', async () => {
    const { m, internal, frames, socket } = manager({engine:'codex'})
    m.prepareHookSnapshot = vi.fn().mockRejectedValueOnce(new Error('fixture')).mockResolvedValueOnce(true)
    await internal.session.start.begin(socket)
    await internal.session.start.begin(socket)
    expect(frames.map(f => [f.type, f.codexHookProtocol, f.hookSyncFailed])).toEqual([
      ['session:create', 1, true],
      ['session:create', 1, false],
    ])
  })

  it('hints the stored engine on resume', async () => {
    const { internal, frames, socket } = manager({ engine: 'codex' }, '00000000-0000-4000-8000-000000000001')
    await internal.session.start.begin(socket)
    expect(frames[0]).toMatchObject({ type: 'session:resume', engine: 'codex' })
  })

  // A live `/model` saves the pick as the CLI's default model: the chat's model
  // goes as a launch argument with session:create, and is never re-applied.
  it.each([
    ['codex', 'gpt-5.5', 'gpt-5.4'],
    ['claude', 'claude-sonnet-5-5', 'claude-opus-5-5'],
  ] as const)('launches a new %s chat on the picked model, without a model change', async (engine, picked, other) => {
    const { m, internal, frames, sent, socket } = manager({ engine, model: picked })
    await internal.session.start.begin(socket)
    expect(frames[0]).toMatchObject({ type: 'session:create', engine, model: picked })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: other, engine })
    expect(m.getEngine()).toBe(engine)
    expect(frames.some((f) => f.type === 'session:change-model')).toBe(false)
    const restarted = sent.find((e) => e.channel === 'session-restarted')
    expect(restarted?.args[1]).toMatchObject({ engine, model: other })
  })

  it.each(['claude', 'codex', 'antigravity'] as const)(
    'a %s resume carries no model and sends no model change, whatever the server reports',
    async (engine) => {
      const { internal, frames, socket } = manager({ engine, model: 'haiku' }, '00000000-0000-4000-8000-000000000001')
      await internal.session.start.begin(socket)
      expect(frames[0]).toMatchObject({ type: 'session:resume' })
      expect(frames[0]).not.toHaveProperty('model')
      internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'claude-opus-5-5', engine })
      internal.session.dispatchMessage({ type: 'session:started', sessionId: 's1', model: 'claude-opus-5-5', engine })
      expect(frames.some((f) => f.type === 'session:change-model')).toBe(false)
    },
  )

  it.each([
    ['antigravity', 'gemini-4-neon-high'],
    ['codex', 'gpt-6-luna'],
    ['claude', 'claude-sonnet-5-5'],
  ] as const)('retains the initial %s pick until there is a conversation to resume', async (engine, model) => {
    const { internal, frames, socket } = manager({ engine, model })
    await internal.session.start.begin(socket)
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', engine, model })
    await internal.session.start.begin(socket)
    expect(frames.at(-1)).toMatchObject({ type: 'session:create', engine, model })
  })

  it('rejects a 6.3.289 substitution before admission, including on Retry, then honours a pick', async () => {
    const { m, internal, frames, socket } = manager({ engine: 'antigravity', model: 'gemini-4-neon-high' })
    const reason = 'Antigravity is not signed in on this Bridge server. Ask an administrator to sign in from the dashboard.'
    const engineNotice = reason + ' This chat runs Claude instead; check Antigravity in the Bridge dashboard.'
    const session = internal.session
    const replay = vi.spyOn(session.core.desk, 'flush')
    for (let i = 0; i < 2; i++) {
      await session.start.begin(socket)
      expect(frames.at(-1)).toMatchObject({ type: 'session:create', engine: 'antigravity', model: 'gemini-4-neon-high' })
      session.dispatchMessage({ type: 'session:created', sessionId: 'wrong', engine: 'claude', engineNotice })
      expect(frames.at(-1)).toEqual({ type: 'session:end' })
      expect(m.getEngine()).toBe('antigravity')
      expect(m.getState()).toMatchObject({ status: 'error', error: reason })
      expect(m.canSubmit()).toBe(false)
      expect(replay).not.toHaveBeenCalled()
    }
    const open = vi.spyOn(session.core, 'openNow').mockImplementation(() => {})
    session.engine.changeModel('gpt-5.5', 'codex')
    expect(open).toHaveBeenCalledOnce()
    await session.start.begin(socket)
    expect(frames.at(-1)).toMatchObject({ type: 'session:create', engine: 'codex', model: 'gpt-5.5' })
  })

  it('does not carry an initial pick into a fallback engine on reconnect', async () => {
    const { internal, frames, socket } = manager({ engine: 'antigravity', model: 'gemini-4-neon-high' })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', engine: 'claude', model: 'claude-sonnet-5-5' })
    await internal.session.start.begin(socket)
    expect(frames.at(-1)).toMatchObject({ type: 'session:create', engine: 'claude' })
    expect(frames.at(-1)).not.toHaveProperty('model')
  })

  it('drops the picked model when the server opened the chat on the other engine', () => {
    // A GPT chat whose ChatGPT side is signed out runs Claude (engine fallback):
    // the GPT model id must not be sent to the Claude session, nor the reverse.
    const gpt = manager({ engine: 'codex', model: 'gpt-6-luna' })
    gpt.internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'claude-opus-5-5', engine: 'claude' })
    expect(gpt.m.getEngine()).toBe('claude')
    expect(gpt.frames.some((f) => f.type === 'session:change-model')).toBe(false)

    const claude = manager({ engine: 'claude', model: 'claude-sonnet-5-5' })
    claude.internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'gpt-6-luna', engine: 'codex' })
    expect(claude.frames.some((f) => f.type === 'session:change-model')).toBe(false)
  })

  it.each([
    ['claude', 'claude-opus-5-5', 'claude-sonnet-5-5'],
    ['codex', 'gpt-6.1-sol', 'gpt-6-luna'],
  ] as const)('keeps the model chosen in an empty %s chat across a server restart', async (engine, initial, chosen) => {
    const { m, internal, frames, socket } = manager({ engine })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: initial, engine })
    m.changeModel(chosen)
    // Server restart: the chat has no conversation yet, so the reconnect creates
    // a fresh session, which the server starts on its default model.
    await internal.session.start.begin(socket)
    expect(frames.filter((f) => f.type === 'session:create')).toHaveLength(1)
    expect(frames.filter((f) => f.type === 'session:create').at(-1)).toMatchObject({ model: chosen })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's2', model: initial, engine })
    // Only the user's own pick went as a change; the restart launched on it.
    expect(frames.filter((f) => f.type === 'session:change-model').map((f) => f.model)).toEqual([chosen])
  })

  // Live 1.0.170 candidate: a model picked while the chat restarted into Plan
  // (no open socket) was lost without a word; the chat stayed on Opus.
  it('keeps a model picked while the chat restarts and applies it when the chat is back', () => {
    const { m, internal, frames, socket } = manager({ engine: 'claude' }, '00000000-0000-4000-8000-000000000001')
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'claude-opus-5-5', engine: 'claude' })
    socket.readyState = 3
    m.changeModel('haiku')
    expect(frames.some((f) => f.type === 'session:change-model')).toBe(false)
    socket.readyState = 1
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's2', model: 'claude-opus-5-5', engine: 'claude' })
    expect(frames.filter((f) => f.type === 'session:change-model').map((f) => f.model)).toEqual(['haiku'])
  })

  it('continues the chat on the other engine when a model of that engine is picked', async () => {
    const { m, internal, frames, sent, socket } = manager({ engine: 'claude' }, '00000000-0000-4000-8000-000000000001')
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'claude-opus-5-5', engine: 'claude' })
    m.changeModel('gpt-6.1-sol', 'codex')
    m.changeModel('claude-sonnet-5-5') // still Claude until the server says otherwise
    expect(frames.filter((f) => f.type !== 'session:resume')).toEqual([
      { type: 'session:workspace-permission', sessionId: 's1', mode: 'bypassPermissions' },
      { type: 'session:switch-engine', engine: 'codex', model: 'gpt-6.1-sol', requestId: expect.any(String), keepHistory: true },
      { type: 'session:change-model', model: 'claude-sonnet-5-5' },
    ])

    internal.session.dispatchMessage({
      type: 'session:restarted', sessionId: 's2', model: 'gpt-6.1-sol', engine: 'codex',
      engineSwitch: { prepareMs: 2, startMs: 90, deliveryMs: 71, nativePrepareMs: 1, nativeIndexMs: -1, nativeReadMs: 2, nativeWriteMs: 65, nativeDispatchMs: 1, nativeAckMs: 64, nativeRecoveryMs: 0, settleMs: 0, finishMs: 5, contextBytes: 1200 },
    })
    expect(m.getEngine()).toBe('codex')
    expect(sent.filter((e) => e.channel === 'session-restarted').at(-1)?.args[1]).toEqual({
      sessionId: 's2', model: 'gpt-6.1-sol', effort: undefined, engine: 'codex',
      engineSwitch: { prepareMs: 2, startMs: 90, deliveryMs: 71, nativePrepareMs: 1, nativeReadMs: 2, nativeWriteMs: 65, nativeDispatchMs: 1, nativeAckMs: 64, nativeRecoveryMs: 0, settleMs: 0, finishMs: 5, contextBytes: 1200 },
    })
    // Back to Claude is the same route; a reconnect keeps the conversation.
    m.changeModel('claude-opus-5-5', 'claude')
    expect(frames.at(-1)).toEqual({ type: 'session:switch-engine', engine: 'claude', model: 'claude-opus-5-5', requestId: expect.any(String), keepHistory: true })
    await internal.session.start.begin(socket)
    expect(frames.at(-1)).toMatchObject({ type: 'session:resume', conversationId: '00000000-0000-4000-8000-000000000001' })
  })

  it('sends one switch for a pick made twice, relays its steps, and takes a pick again once it ends', () => {
    const { m, internal, frames, sent } = manager({ engine: 'claude' }, '00000000-0000-4000-8000-000000000001')
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'claude-opus-5-5', engine: 'claude' })
    const switches = () => frames.filter((f) => f.type === 'session:switch-engine' || f.type === 'session:change-model')
    m.changeModel('gpt-6.1-sol', 'codex')
    m.changeModel('gpt-6.1-sol', 'codex') // a second click while it runs
    m.changeModel('claude-opus-5-5', 'antigravity') // or a switch elsewhere: the running one decides first
    expect(switches()).toHaveLength(1)
    internal.session.dispatchMessage({ type: 'session:engine-switch-progress', step: 'stopping' })
    internal.session.dispatchMessage({ type: 'session:engine-switch-progress', step: 'unknown-step' })
    expect(sent.filter((e) => e.channel === 'engine-switch-progress').map((e) => e.args)).toEqual([['tab', { step: 'stopping' }]])
    internal.session.dispatchMessage({ type: 'session:engine-switch-failed', error: 'The chat has no running session on the server' })
    m.changeModel('gpt-6.1-sol', 'codex')
    expect(switches()).toHaveLength(2)
  })

  it('undoes the tab request when the server refuses the switch', async () => {
    const { m, internal, frames, socket } = manager({ engine: 'claude' })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'claude-opus-5-5', engine: 'claude' })
    m.changeModel('gpt-6.1-sol', 'codex')
    internal.session.dispatchMessage({ type: 'session:engine-switch-failed', error: 'Failed to switch engine: boom' })
    expect(m.getEngine()).toBe('claude')
    // A reconnect of the still-empty chat creates it on Claude again, without
    // the GPT pick.
    await internal.session.start.begin(socket)
    expect(frames.filter((f) => f.type === 'session:create').at(-1)).toMatchObject({ engine: 'claude' })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's2', model: 'claude-opus-5-5', engine: 'claude' })
    expect(frames.some((f) => f.type === 'session:change-model' && f.model === 'gpt-6.1-sol')).toBe(false)
  })

  it('ignores a restart before the socket has authenticated a session', () => {
    const { internal, sent } = manager({ engine: 'claude' })
    internal.session.dispatchMessage({ type: 'session:restarted', sessionId: 'early', engine: 'codex' })
    expect(sent.some((e) => e.channel === 'session-restarted')).toBe(false)
    expect(internal.getEngine()).toBe('claude')
  })

  it('keeps the shown chat when the joining engine goes on from it, and reloads it otherwise', () => {
    const { internal } = manager({ engine: 'claude' })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', engine: 'claude' })
    const clear = vi.spyOn(internal.session.history, 'clearJsonlCache')
    internal.session.dispatchMessage({ type: 'session:restarted', sessionId: 's2', engine: 'codex', historyKept: true })
    expect(clear).not.toHaveBeenCalled()
    internal.session.dispatchMessage({ type: 'session:restarted', sessionId: 's3', engine: 'claude' })
    expect(clear).toHaveBeenCalledTimes(1)
  })

  it('shows the native history fallback notice after a successful switch', () => {
    const { internal, sent } = manager({ engine: 'claude' })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', engine: 'claude' })
    const engineNotice = 'The history is included with your next message.'
    internal.session.dispatchMessage({
      type: 'session:restarted', sessionId: 's2', engine: 'codex', engineNotice,
      engineSwitch: { prepareMs: 2, startMs: 90, contextBytes: 1200 },
    })
    expect(sent.filter((e) => e.channel === 'session-restarted').at(-1)?.args[1]).toMatchObject({
      sessionId: 's2', engine: 'codex', engineNotice,
    })
  })

  it('tells the user why an engine switch was refused, without a restart', () => {
    const { internal, sent } = manager({ engine: 'claude' })
    internal.session.dispatchMessage({ type: 'session:engine-switch-failed', error: 'ChatGPT is not signed in on this Bridge server.' })
    expect(sent.find((e) => e.channel === 'session-restarted')?.args[1]).toEqual({
      inPlace: true,
      engineNotice: 'Could not switch the agent: ChatGPT is not signed in on this Bridge server.',
    })
  })
  it('does not send a model change when codex already started on the picked model', () => {
    const { internal, frames } = manager({ engine: 'codex', model: 'gpt-5.5' })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'gpt-5.5', engine: 'codex' })
    expect(frames.some((f) => f.type === 'session:change-model')).toBe(false)
  })

  it('trusts a resumed transcript engine over the tab request', () => {
    const { m, internal } = manager({ engine: 'codex' }, '00000000-0000-4000-8000-000000000001')
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', engine: 'claude' })
    expect(m.getEngine()).toBe('claude')
  })

  it('asks for the GPT list and stores the main agent through the socket', () => {
    const { m, frames } = manager({})
    m.requestCodexModels()
    m.requestEngineModels('antigravity')
    m.requestEngineModels('codex', true)
    m.setDefaultEngine('codex')
    expect(frames).toEqual([
      { type: 'codex:models' },
      { type: 'engine:models', engine: 'antigravity' },
      { type: 'engine:models', engine: 'codex', preferences: true },
      { type: 'agent:set-default-engine', engine: 'codex' },
    ])
  })

  it('routes a pick by the engine of its selector group, not by the model id', () => {
    const { m, internal, frames } = manager({ engine: 'claude' }, '00000000-0000-4000-8000-000000000001')
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'claude-opus-5-5', engine: 'claude' })
    // Antigravity also lists Claude model ids.
    m.changeModel('claude-opus-5-5-high', 'antigravity')
    expect(frames.at(-1)).toEqual({ type: 'session:switch-engine', engine: 'antigravity', model: 'claude-opus-5-5-high', requestId: expect.any(String), keepHistory: true })
    internal.session.dispatchMessage({ type: 'session:restarted', sessionId: 's2', model: 'claude-opus-5-5-high', engine: 'antigravity' })
    // In an Antigravity chat an unqualified id stays on Antigravity.
    m.changeModel('gemini-4-neon-high')
    expect(frames.at(-1)).toEqual({ type: 'session:change-model', model: 'gemini-4-neon-high' })
    m.changeModel('claude-sonnet-5-5', 'claude')
    expect(frames.at(-1)).toEqual({ type: 'session:switch-engine', engine: 'claude', model: 'claude-sonnet-5-5', requestId: expect.any(String), keepHistory: true })
  })

  it('reports the main agent to the host callback', () => {
    const seen: string[] = []
    tabHooks.onAgentPreferences = (_tab, engine) => { seen.push(engine) }
    const { internal, sent } = manager({})
    internal.session.dispatchMessage({ type: 'agent:preferences', defaultEngine: 'codex' })
    internal.session.dispatchMessage({ type: 'agent:preferences', error: 'Unknown engine' })
    expect(seen).toEqual(['codex'])
    expect(sent.filter((e) => e.channel === 'agent-preferences').map((e) => e.args[1]))
      .toEqual([{ defaultEngine: 'codex' }, { error: 'Unknown engine' }])
  })
})

describe('engine replies relayed to the webview', () => {
  function ctx(): { ctx: HandlerCtx; sent: Array<{ channel: string; args: unknown[] }> } {
    const sent: Array<{ channel: string; args: unknown[] }> = []
    const value = {
      tabId: 'tab-1',
      window: { webContents: { send: (channel: string, ...args: unknown[]) => sent.push({ channel, args }) } },
    } as unknown as HandlerCtx
    return { ctx: value, sent }
  }

  it('forwards the GPT list with the account and normalizes a missing list', () => {
    const { ctx: c, sent } = ctx()
    const model = { id: 'gpt-5.5', model: 'gpt-5.5', displayName: 'GPT-5.5', description: '', isDefault: true, defaultReasoningEffort: null, reasoningEfforts: [] }
    handleServerMessage({ type: 'codex:models', models: [model], account: { loggedIn: false } }, c)
    handleServerMessage({ type: 'codex:models', error: { kind: 'tls', message: 'TLS failed' } } as never, c)
    expect(sent.map((e) => [e.channel, e.args[0], e.args[1]])).toEqual([
      ['codex-models', 'tab-1', { models: [model], account: { loggedIn: false } }],
      ['codex-models', 'tab-1', { models: [], error: { kind: 'tls', message: 'TLS failed' } }],
    ])
  })

  it('forwards an engine model list and drops what is not an engine id', () => {
    const { ctx: c, sent } = ctx()
    const model = { id: 'fake-pro', model: 'fake-pro-medium', displayName: 'Fake Pro', description: '', isDefault: false, defaultReasoningEffort: 'medium', reasoningEfforts: ['low', 'medium'] }
    handleServerMessage({ type: 'engine:models', engine: 'antigravity', models: [model] }, c)
    handleServerMessage({ type: 'engine:models', engine: 'Not an engine', error: 'Unknown engine' } as never, c)
    expect(sent.map((e) => [e.channel, e.args[0], e.args[1]])).toEqual([
      ['engine-models', 'tab-1', { engine: 'antigravity', models: [model] }],
      ['engine-models', 'tab-1', { engine: null, models: [], error: 'Unknown engine' }],
    ])
  })

  it('forwards the sign-in gate without the server session id', () => {
    const { ctx: c, sent } = ctx()
    handleServerMessage({ type: 'codex:auth', sessionId: 's1', loggedIn: false, email: null }, c)
    expect(sent).toEqual([{ channel: 'codex-auth', args: ['tab-1', { loggedIn: false, email: null }] }])
  })

  it('forwards the engines sign-in state with the main agent', () => {
    const { ctx: c, sent } = ctx()
    const notified: string[] = []
    c.notifyAgentPreferences = (engine) => notified.push(engine)
    const auth = { claude: { loggedIn: false, reason: 'Claude is not signed in on this Bridge server.' }, codex: { loggedIn: true, reason: null } }
    handleServerMessage({ type: 'agent:preferences', defaultEngine: 'claude', auth }, c)
    expect(sent).toEqual([{ channel: 'agent-preferences', args: ['tab-1', { defaultEngine: 'claude', auth }] }])
    expect(notified).toEqual(['claude'])
  })

  it('W36: an engine the server registers is kept even when this client has never heard of it', () => {
    const { ctx: c } = ctx()
    const notified: string[] = []
    const noted: string[][] = []
    c.notifyAgentPreferences = (engine) => notified.push(engine)
    c.noteEngines = (list) => noted.push(list.map((info) => info.id))
    const nova = { id: 'nova', name: 'Nova', icon: 'fa-star', newChats: 'New chats run Nova', cliName: 'Nova CLI',
      modes: 'session' as const, reportsEffort: false, consoleModeHint: null, consoleWaitsForOutput: false, saysNoPlanLimits: false }
    handleServerMessage({ type: 'agent:preferences', defaultEngine: 'nova', engines: [nova, { ...nova, id: 'Bad Id' }] }, c)
    expect(notified).toEqual(['nova'])
    expect(noted).toEqual([['nova']])
  })

  it('tells the webview why a new chat runs on the other engine', () => {
    const { ctx: c, sent } = ctx()
    const noop = () => undefined
    Object.assign(c, {
      noteIdentityConfirmed: noop, setState: noop,
      setSettingsDir: noop, notifySessionInfo: noop, notifyAuthenticated: noop,
    })
    const engineNotice = 'Claude is not signed in on this Bridge server. This chat runs ChatGPT instead; sign Claude in from the Bridge dashboard.'
    handleServerMessage({ type: 'session:created', sessionId: 's1', engine: 'codex', engineNotice }, c)
    expect(sent.find((e) => e.channel === 'session-restarted')?.args).toEqual([
      'tab-1',
      { sessionId: 's1', effort: undefined, model: undefined, engine: 'codex', engineNotice },
    ])
  })
})
