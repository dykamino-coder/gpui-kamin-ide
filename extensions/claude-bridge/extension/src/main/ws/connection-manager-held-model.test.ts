import { describe, expect, it, vi } from 'vitest'

// A model or engine pick in a chat with no socket (a restored, dormant chat
// waking up; a reconnect) used to be dropped, while an engine pick changed the
// tab's own engine anyway. The pick now waits for the session and is sent once.

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))

import { catchUp, type CatchUpHost } from '@kamin/bridge-host/catch-up'
import { manager, tabHooks } from './connection-test-manager'

describe('tab model', () => {
  it('stops at the newest live model even when older pages arrive afterwards', () => {
    const { m, internal } = manager({ engine: 'codex' })
    const readPosition = vi.fn(() => 300)
    internal.session.history.cachedJsonlEntries = [
      { type: 'assistant', get _pos() { return readPosition() }, model: 'earlier' },
      { type: 'assistant', model: 'live' },
      { type: 'assistant', model: '<synthetic>' },
      { type: 'assistant', _ord: 50, model: 'page' },
    ]
    expect(m.getLastModel()).toBe('live')
    expect(readPosition).not.toHaveBeenCalled()
  })

  it('resolves equal file positions by arrival and stops at a foreign engine', () => {
    const { m, internal } = manager({ engine: 'codex' })
    internal.session.history.cachedJsonlEntries = [
      { type: 'assistant', _pos: 200, model: 'early' },
      { type: 'assistant', _ord: 200, model: 'late' },
      { type: 'assistant', _pos: 10, model: 'older' },
    ]
    expect(m.getLastModel()).toBe('late')
    internal.session.history.cachedJsonlEntries.push({ type: 'assistant', engine: 'claude', model: 'other' })
    expect(m.getLastModel()).toBeNull()
  })

  it('keeps a confirmed choice across replay and clears it on an engine switch', () => {
    const { m, internal } = manager({ engine: 'codex' })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 'chat', engine: 'codex', model: 'astra' })
    internal.session.dispatchMessage({ type: 'jsonl:entries', replay: true, entries: [
      { type: 'assistant', engine: 'codex', model: 'old' },
    ] })
    expect(m.getLastModel()).toBe('astra')
    internal.session.dispatchMessage({ type: 'session:started', sessionId: 'chat', engine: 'claude' })
    expect(m.getLastModel()).toBeNull()
  })

  it('uses file order, nested model names and switch boundaries without a confirmed choice', () => {
    const { m, internal } = manager({ engine: 'codex' })
    const add = (entry: unknown) => internal.session.dispatchMessage({ type: 'jsonl:entries', entries: [entry] })
    add({ type: 'assistant', _pos: 100, message: { model: 'sol' } })
    add({ type: 'assistant', _pos: 20, model: 'older' })
    add({ type: 'assistant', message: { model: '<synthetic>' } })
    expect(m.getLastModel()).toBe('sol')
    add({ type: 'system', subtype: 'engine_switch' })
    expect(m.getLastModel()).toBeNull()
  })
})

describe('collaboration receipts belong to an authenticated engine session', () => {
  const initial = { selected: 'default', available: ['plan'] }
  const plan = { selected: 'plan', available: ['plan'] }

  it.each([true, false])('restores image progress alongside live text (image first: %s)', imageFirst => {
    const { m, internal } = manager({ engine: 'codex' })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 'live', engine: 'codex' })
    const send = internal.session.window.webContents.send
    const stream = (entry: unknown) => internal.session.dispatchMessage({ type: 'streaming:entry', sessionId: 'live', entry })
    const image = (active: boolean) => stream({
      __imageGeneration: true, __streaming: active, message: { id: 'progress:image', content: [] },
    })
    const text = () => stream({ __streaming: true, message: { id: 'turn', content: [{ type: 'text', text: 'a' }] } })
    m.setRendererMuted(false)
    m.setRendererMuted(true)
    send.mockClear()
    for (const start of imageFirst ? [() => image(true), text] : [text, () => image(true)]) start()
    internal.session.dispatchMessage({ type: 'streaming:delta', sessionId: 'live', msgId: 'turn', blockIdx: 0, kind: 'text', appendText: 'b' })
    const live = () => send.mock.calls.filter(([name]: string[]) => name === 'streaming-entry').map((args: unknown[]) => args[2])
    expect(live()).toEqual([])
    m.setRendererMuted(false)
    const answer = expect.objectContaining({ message: { id: 'turn', content: [{ type: 'text', text: 'ab' }] } })
    const progress = expect.objectContaining({ __imageGeneration: true, __streaming: true })
    expect(live()).toEqual([answer, progress])
    send.mockClear()
    m.replayJsonlToRenderer({ to: send })
    expect(live()).toEqual([answer, progress])
    send.mockClear()
    catchUp({ getTabManager: () => ({ getConnection: () => m }) } as unknown as CatchUpHost, [],
      { transcript: { tabId: 'tab', source: 'window' } }, send)
    expect(live()).toEqual([answer, progress])
    m.setRendererMuted(true)
    send.mockClear()
    image(false)
    m.setRendererMuted(false)
    expect(live()).toEqual([expect.objectContaining({ __imageGeneration: true, __streaming: false })])
    expect(m.getViewSnapshot().streams[0]).toEqual(answer)
    image(true)
    internal.session.dispatchMessage({ type: 'session:activity', sessionId: 'live', hookDriven: true, isWorking: false })
    expect(m.getViewSnapshot().streams.at(-1)?.__streaming).toBe(false)
    image(true)
    internal.session.setState({ status: 'disconnected' })
    expect(live().at(-1)).toMatchObject({ __imageGeneration: true, __streaming: false })
    expect(m.getViewSnapshot().streams.at(-1)?.__streaming).toBe(false)
  })

  it('persists the switched conversation once even if the identity announcement is delayed or repeated', () => {
    const { internal } = manager({ engine: 'claude' })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 'old', engine: 'claude' })
    const notify = vi.fn()
    internal.tabHooks.onConversationId = notify
    const receipt = { sessionId: 'new', engine: 'codex', conversationId: 'target', revision: 1, continues: 'source' }
    internal.session.dispatchMessage({ type: 'session:restarted', ...receipt })
    expect(notify).toHaveBeenCalledWith(internal.session.tabId, 'target', 'source')
    internal.session.dispatchMessage({ type: 'session:conversation-id', ...receipt })
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it.each(['claude', 'codex', 'antigravity'] as const)('ignores old activity after switching to %s', engine => {
    const { internal } = manager({ engine })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 'old', engine })
    internal.session.dispatchMessage({ type: 'session:restarted', sessionId: 'live', engine })
    const send = internal.session.window.webContents.send
    send.mockClear()
    const activity = (sessionId: string, data: object) =>
      internal.session.dispatchMessage({ type: 'session:activity', sessionId, hookDriven: true, ...data })
    activity('live', { isWorking: true, promptReady: false })
    activity('old', { isWorking: false, hibernation: 'asleep' })
    activity('old', { isWorking: false })
    expect(internal.session.hibernating).toBe(false)
    expect(send.mock.calls.filter(([channel]: string[]) => channel === 'session:activity')).toHaveLength(1)
  })

  it('keeps the active turn and its image progress through a waiting-only hook', () => {
    const { internal, m } = manager({ engine: 'antigravity' })
    const sessionId = 'live'
    internal.session.dispatchMessage({ type: 'session:created', sessionId, engine: 'antigravity' })
    const activity = { type: 'session:activity', sessionId, hookDriven: true }
    internal.session.dispatchMessage({ ...activity, isWorking: true, promptReady: false })
    internal.session.dispatchMessage({ type: 'streaming:entry', sessionId, entry: {
      __imageGeneration: true, __streaming: true, message: { id: 'progress:image', content: [] },
    } })
    const send = internal.session.window.webContents.send
    send.mockClear()
    internal.session.dispatchMessage({ ...activity, waiting: true })
    expect(send).toHaveBeenCalledWith('session:activity', 'tab',
      expect.objectContaining({ waiting: true, isWorking: true, promptReady: false }))
    expect(m.getViewSnapshot().streams.at(-1)?.__streaming).toBe(true)
    internal.session.dispatchMessage({ ...activity, isWorking: false, waiting: false })
    expect(m.getViewSnapshot().streams.at(-1)?.__streaming).toBe(false)
  })

  it('keeps late frames from another session out of both the view and live replay', () => {
    const { internal } = manager({ engine: 'codex' })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 'live', engine: 'codex' })
    const send = internal.session.window.webContents.send
    send.mockClear()
    for (const sessionId of ['live', 'old', undefined]) {
      const entry = { __streaming: true, message: { id: 'answer', content: [{ type: 'text', text: '' }] } }
      internal.session.dispatchMessage({ type: 'streaming:entry', sessionId, entry })
      internal.session.dispatchMessage({ type: 'streaming:delta', sessionId, msgId: 'answer', blockIdx: 0, kind: 'text', appendText: String(sessionId) })
      internal.session.dispatchMessage({ type: 'streaming:status', sessionId, code: 429 })
    }
    expect(send.mock.calls.map(([name]: string[]) => name).filter((name: string) => name.startsWith('streaming-')))
      .toEqual(['streaming-entry', 'streaming-delta', 'streaming-status'])
    internal.session.dispatchMessage({ type: 'streaming:entry', sessionId: 'live', entry: { __streaming: false, message: { id: 'previous' } } })
    expect(internal.getViewSnapshot().streams[0].message.content[0].text).toBe('live')
  })

  it('does not replace the new chat model or sign-in state with an old session reply', () => {
    const { internal } = manager({ engine: 'codex' })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 'live', engine: 'codex' })
    const send = internal.session.window.webContents.send
    send.mockClear()
    for (const sessionId of ['old', 'live']) {
      internal.session.dispatchMessage({ type: 'session:model-changed', sessionId, model: sessionId, inPlace: true })
      internal.session.dispatchMessage({ type: 'codex:auth', sessionId, loggedIn: sessionId === 'live' })
    }
    expect(send.mock.calls.filter(([name]: string[]) => name === 'session-restarted').map((args: any[]) => args[2].model)).toEqual(['live'])
    expect(send.mock.calls.filter(([name]: string[]) => name === 'codex-auth').map((args: any[]) => args[2].loggedIn)).toEqual([true])
  })

  it.each([undefined, '', 'old'])('ignores a standalone receipt with id %s', sessionId => {
    const { m, internal } = manager({ engine: 'codex' })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 'chat', engine: 'codex', codexCollaboration: initial })
    const before = m.getWorkspacePermission()
    internal.session.dispatchMessage({ type: 'session:codex-collaboration', sessionId, codexCollaboration: plan })
    expect(m.codexCollaboration).toEqual(initial)
    expect(m.getWorkspacePermission()).toBe(before)
  })

  it('keeps the last valid mode through malformed updates and clears it on engine switch', () => {
    const { m, internal } = manager({ engine: 'codex' })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 'chat', engine: 'codex', codexCollaboration: initial })
    for (const codexCollaboration of [undefined, {}, { selected: 'plan' }, { selected: 'other', available: [] }]) {
      internal.session.dispatchMessage({ type: 'session:codex-collaboration', sessionId: 'chat', codexCollaboration })
      expect(m.codexCollaboration).toEqual(initial)
    }
    internal.session.dispatchMessage({ type: 'session:restarted', sessionId: 'new', engine: 'claude' })
    internal.session.dispatchMessage({ type: 'session:codex-collaboration', sessionId: 'new', codexCollaboration: plan })
    expect(m.codexCollaboration).toBeUndefined()
  })

  it('supports a registry without mode metadata and never submits on a reconnecting socket', () => {
    const { m, internal, frames, socket } = manager({ engine: 'codex' })
    const previous = tabHooks.engines
    try {
      internal.session.link.adopt(socket)
      internal.session.dispatchMessage({ type: 'agent:preferences', engines: [{ id: 'codex', name: 'ChatGPT' }] })
      internal.session.dispatchMessage({ type: 'session:created', sessionId: 'chat', engine: 'codex', codexCollaboration: plan })
      m.changeCodexCollaboration('default', 'chat')
      internal.session.setState({ status: 'connected', sessionId: 'chat' })
      m.changeCodexCollaboration('plan', 'chat')
      expect(frames.filter(f => f.type === 'session:codex-collaboration').map(f => f.mode)).toEqual(['default'])
    } finally { tabHooks.engines = previous }
  })
})

describe('a model pick made while the chat has no socket', () => {
  it('changes nothing alone and is sent once the session is back', () => {
    const { m, internal, frames, socket } = manager({ engine: 'claude' })
    m.changeModel('gpt-6.2-sol', 'codex', 'turn-1')
    // Nothing was sent, and the tab still runs its engine.
    expect(frames).toEqual([])
    expect(m.getEngine()).toBe('claude')
    expect(internal.session.config.engine).toBe('claude')

    internal.session.link.adopt(socket)
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'claude-opus-5-5', engine: 'claude' })
    expect(frames.filter((f) => f.type === 'session:switch-engine')).toEqual([
      { type: 'session:switch-engine', engine: 'codex', model: 'gpt-6.2-sol', requestId: expect.any(String), keepHistory: true, shownTurn: 'turn-1' },
    ])
    // A reconnect before the answer asks once more, as the same request; a later one does not.
    for (const sessionId of ['s2', 's3'])
      internal.session.dispatchMessage({ type: 'session:created', sessionId, model: 'claude-opus-5-5', engine: 'claude' })
    const picks = frames.filter((f) => f.type === 'session:switch-engine')
    expect(picks).toHaveLength(2)
    expect(picks[1]).toEqual(picks[0])
  })

  it('keeps only the last pick, on the same engine too', () => {
    const { m, internal, frames, socket } = manager({ engine: 'claude' })
    m.changeModel('claude-sonnet-5-5')
    m.changeModel('claude-haiku-5-5')
    internal.session.link.adopt(socket)
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'claude-opus-5-5', engine: 'claude' })
    expect(frames.filter((f) => f.type === 'session:change-model').map((f) => f.model)).toEqual(['claude-haiku-5-5'])
  })

  it('says whether the model list could be asked for', () => {
    const { m, internal, frames, socket } = manager({ engine: 'claude' })
    expect(m.requestEngineModels('codex')).toBe(false)
    internal.session.link.adopt(socket)
    expect(m.requestEngineModels('codex', true)).toBe(true)
    expect(frames).toEqual([{ type: 'engine:models', engine: 'codex', preferences: true }])
  })

  it('asks for a held model list once the session is back', () => {
    const { m, internal, frames, socket } = manager({ engine: 'claude' })
    expect(m.requestEngineModels('codex', false, true)).toBe(false)
    expect(m.requestEngineModels('codex', true, true)).toBe(false)
    expect(m.requestEngineModels('antigravity')).toBe(false)
    internal.session.link.adopt(socket)
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'claude-opus-5-5', engine: 'claude' })
    expect(frames.filter((f) => f.type === 'engine:models')).toEqual([
      { type: 'engine:models', engine: 'codex', preferences: true },
    ])
  })
})
