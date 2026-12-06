import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from '@kaminide/host-compat'
import type { ConnectionConfig, PermissionDecision } from '../../shared/types'

const execute = vi.hoisted(() => vi.fn())
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: execute }))
import { ConnectionManager } from './connection-manager'
import * as vscode from 'vscode'

const managers: ConnectionManager[] = []
const originalEngines = ConnectionManager.engines
afterEach(() => {
  for (const manager of managers.splice(0)) manager.dispose()
  ConnectionManager.engines = originalEngines
  ConnectionManager.onWorkspacePermission = null
  vi.clearAllMocks()
})

function fixture(tab = 'parent', options?: { engine?: string; restored?: string; selection?: string; fresh?: boolean }) {
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic', engine: options?.engine } as ConnectionConfig,
    { webContents: { send: publish } } as unknown as BrowserWindow, tab, undefined, options?.restored, options?.selection)
  managers.push(manager)
  const frames: any[] = []
  const socket = { readyState: 1, bufferedAmount: 0, send: (frame: string) => frames.push(JSON.parse(frame)), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() }
  const internal = manager as any
  // These tests exercise legacy calls; durable executor/journal behaviour has
  // its own disk-backed fixture in mcp-executor-journal.test.ts.
  internal.announceExecutor = vi.fn()
  internal.ws = socket
  internal.dispatchMessage({ type: 'session:created', sessionId: tab })
  if (!options?.fresh) manager.setPermissionMode('ask')
  const permissions = {
    getToolCategory: vi.fn(() => 'shell'), checkPermission: vi.fn(() => 'ask'), setSessionPermission: vi.fn(),
  }
  internal.permissionManager = permissions
  const call = (id = 'request', taskOwner?: string) => internal.dispatchMessage({ type: 'mcp:call', requestId: id, toolName: 'Bash', input: {}, taskOwner })
  const ack = (id = 'request', accepted = true) => internal.dispatchMessage({ type: 'mcp:result-ack', sessionId: tab, requestId: id, accepted })
  const terminal = () => publish.mock.calls.filter(([channel, , payload]) => channel === 'mcp-activity' && payload.status !== 'pending')
  return { manager, internal, frames, socket, publish, permissions, call, ack, terminal }
}

describe('INC-2026-0077 MCP permission provenance and ownership', () => {
  it('reports policy denial without inventing a user response or publishing a prompt', async () => {
    const f = fixture()
    f.permissions.checkPermission.mockReturnValue('deny')
    f.call()
    await vi.waitFor(() => expect(f.frames).toHaveLength(1))
    expect(f.frames[0]).toMatchObject({ type: 'mcp:denied', sessionId: 'parent', requestId: 'request', reason: 'Permission denied by policy' })
    expect(f.publish.mock.calls.some(([channel]) => channel === 'permission-request')).toBe(false)
    expect(execute).not.toHaveBeenCalled()
    f.ack()
    await vi.waitFor(() => expect(f.manager.hasPendingMcp('request')).toBe(false))
    expect(f.terminal()).toHaveLength(1)
  })

  it.each<PermissionDecision>(['deny', 'allow_once', 'allow_session', 'always'])('answers an explicit %s exactly once', async decision => {
    execute.mockResolvedValue('executed once')
    const f = fixture()
    f.call()
    expect(f.internal.pendingPermissions.size).toBe(1)
    expect(execute).not.toHaveBeenCalled()
    const late = f.internal.pendingPermissions.get('request')
    f.manager.respondPermission('request', decision)
    late('allow_session')
    f.manager.respondPermission('request', 'allow_once')
    await vi.waitFor(() => expect(f.frames).toHaveLength(1))
    expect(execute).toHaveBeenCalledTimes(decision === 'deny' ? 0 : 1)
    expect(f.permissions.setSessionPermission).toHaveBeenCalledTimes(['allow_session', 'always'].includes(decision) ? 1 : 0)
    if (decision === 'deny') expect(f.frames[0].reason).toBe('User denied permission')
    else expect(f.frames[0]).toMatchObject({ type: 'mcp:response', result: 'executed once' })
    f.ack()
    f.ack()
    await vi.waitFor(() => expect(f.manager.hasPendingMcp('request')).toBe(false))
    f.call()
    expect(f.terminal()).toHaveLength(1)
    expect(f.internal.pendingPermissions.size).toBe(0)
    expect(f.publish.mock.calls.filter(([channel]) => channel === 'permission-resolved')).toHaveLength(1)
  })

  it('keeps unanswered requests pending and rejects another parent response', async () => {
    const a = fixture('a')
    const b = fixture('b')
    a.call()
    b.manager.respondPermission('request', 'allow_once')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).not.toHaveBeenCalled()
    expect(a.frames).toHaveLength(0)
    expect(a.terminal()).toHaveLength(0)
    expect(a.manager.hasPendingMcp('request')).toBe(true)
    expect(a.internal.pendingPermissions.size).toBe(1)
  })

  it.each(['disconnect', 'socket-close'])('cancels pending approval on %s and delivers the distinct reason on reattach', async action => {
    const f = fixture()
    f.call()
    const late = f.internal.pendingPermissions.get('request')
    if (action === 'disconnect') f.manager.disconnect()
    else f.internal.setState({ status: 'disconnected' }) // websocket close handler
    late('always')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(f.internal.pendingPermissions.size).toBe(0)
    expect(f.publish.mock.calls.filter(([channel]) => channel === 'permission-resolved')).toHaveLength(1)
    expect(f.frames).toHaveLength(0)
    f.internal.ws = f.socket
    f.internal.dispatchMessage({ type: 'session:created', sessionId: 'parent' })
    expect(f.frames).toHaveLength(1)
    expect(f.frames[0].reason).toBe('Permission request cancelled: connection disconnected')
    f.ack()
    await vi.waitFor(() => expect(f.manager.hasPendingMcp('request')).toBe(false))
    expect(f.terminal()).toHaveLength(1)
    expect(execute).not.toHaveBeenCalled()
    expect(f.permissions.setSessionPermission).not.toHaveBeenCalled()
  })

  it.each(['dispose', 'replacement'])('reconciles a pending prompt on %s without a late execution or duplicate terminal outcome', async action => {
    const f = fixture()
    f.call()
    const late = f.internal.pendingPermissions.get('request')
    if (action === 'dispose') f.manager.dispose()
    else f.internal.dispatchMessage({ type: 'session:created', sessionId: 'replacement' })
    late('allow_session')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(f.internal.pendingPermissions.size).toBe(0)
    expect(f.manager.hasPendingMcp('request')).toBe(false)
    expect(f.terminal()).toHaveLength(1)
    expect(f.terminal()[0]![2]).toMatchObject({ requestId: 'request', status: 'denied', result: 'MCP call cancelled: session ended' })
    expect(f.frames).toHaveLength(0)
    expect(execute).not.toHaveBeenCalled()
    expect(f.permissions.setSessionPermission).not.toHaveBeenCalled()
  })

  it('only the owning task can cancel an approval, with a cancellation reason', async () => {
    const f = fixture()
    f.internal.dispatchMessage({ type: 'session:created', sessionId: 'parent', mcpTaskOwner: 'owner' })
    f.call('request', 'owner')
    f.internal.dispatchMessage({ type: 'mcp:cancel', requestId: 'request', taskOwner: 'other' })
    expect(f.internal.pendingPermissions.size).toBe(1)
    f.internal.dispatchMessage({ type: 'mcp:cancel', requestId: 'request', taskOwner: 'owner' })
    await vi.waitFor(() => expect(f.frames).toHaveLength(1))
    expect(f.frames[0]).toMatchObject({ reason: 'Permission request cancelled', taskOwner: 'owner' })
    f.ack()
    await vi.waitFor(() => expect(f.manager.hasPendingMcp('request')).toBe(false))
    expect(execute).not.toHaveBeenCalled()
  })

  it('ignores output and completion from an ended session when its request id is reused', async () => {
    let complete!: (result: string) => void
    let output!: (chunk: string) => void
    execute.mockImplementation((_tool, _input, options) => {
      output = options.onOutput
      return new Promise<string>(resolve => { complete = resolve })
    })
    const f = fixture()
    f.call()
    f.manager.respondPermission('request', 'allow_once')
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    f.internal.dispatchMessage({ type: 'session:created', sessionId: 'replacement' })
    f.call()
    output('late old output')
    expect(f.internal.pendingMcpCalls.get('request').output).toBeUndefined()
    complete('late old result')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(f.internal.pendingPermissions.size).toBe(1)
    expect(f.frames).toHaveLength(0)
    expect(f.terminal()).toHaveLength(1)
    f.manager.respondPermission('request', 'deny')
    await vi.waitFor(() => expect(f.frames).toHaveLength(1))
    expect(f.frames[0]).toMatchObject({ sessionId: 'replacement', reason: 'User denied permission' })
    f.internal.dispatchMessage({ type: 'mcp:result-ack', sessionId: 'replacement', requestId: 'request', accepted: true })
    await vi.waitFor(() => expect(f.manager.hasPendingMcp('request')).toBe(false))
    expect(f.terminal()).toHaveLength(2)
    expect(execute).toHaveBeenCalledOnce()
  })

  it.each(['dispose', 'replacement', 'task-cancel'])('does not start an approved tool if %s occurs while its executor loads', async action => {
    execute.mockResolvedValue('must not execute')
    const f = fixture()
    f.call()
    f.manager.respondPermission('request', 'allow_once')
    // Permission resumed, but the executor's dynamic import has not resumed.
    await Promise.resolve()
    expect(execute).not.toHaveBeenCalled()
    if (action === 'dispose') f.manager.dispose()
    else if (action === 'replacement') f.internal.dispatchMessage({ type: 'session:created', sessionId: 'replacement' })
    else f.internal.dispatchMessage({ type: 'mcp:cancel', requestId: 'request' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).not.toHaveBeenCalled()
    if (action === 'task-cancel') {
      expect(f.frames[0]).toMatchObject({ reason: 'Permission request cancelled' })
      f.ack()
      await vi.waitFor(() => expect(f.manager.hasPendingMcp('request')).toBe(false))
    }
    expect(f.terminal()).toHaveLength(1)
  })

  it('registers the pending decision before publishing, so an immediate response is retained', async () => {
    execute.mockResolvedValue('immediate')
    const f = fixture()
    f.publish.mockImplementation(channel => { if (channel === 'permission-request') f.manager.respondPermission('request', 'allow_once') })
    f.call()
    await vi.waitFor(() => expect(f.frames).toHaveLength(1))
    expect(execute).toHaveBeenCalledOnce()
    f.ack()
    await vi.waitFor(() => expect(f.manager.hasPendingMcp('request')).toBe(false))
  })

  it('fails closed when prompt publication fails, preserving the transport cause', async () => {
    const f = fixture()
    f.publish.mockImplementation(channel => { if (channel === 'permission-request') throw new Error('synthetic IPC unavailable') })
    f.call()
    await vi.waitFor(() => expect(f.frames).toHaveLength(1))
    expect(f.frames[0].reason).toBe('Permission request delivery failed: synthetic IPC unavailable')
    expect(f.internal.pendingPermissions.size).toBe(0)
    expect(execute).not.toHaveBeenCalled()
    f.ack()
    await vi.waitFor(() => expect(f.manager.hasPendingMcp('request')).toBe(false))
  })

  it('reports failed acknowledgement separately and clears the request without retrying execution', async () => {
    const f = fixture()
    f.permissions.checkPermission.mockReturnValue('deny')
    f.call()
    await vi.waitFor(() => expect(f.frames).toHaveLength(1))
    f.ack('request', false)
    await vi.waitFor(() => expect(f.manager.hasPendingMcp('request')).toBe(false))
    expect(f.terminal()).toHaveLength(1)
    expect(f.terminal()[0]![2].result).toContain('Delivery failed: Error: Server no longer accepts this MCP result')
    expect(vscode.window.showWarningMessage).toHaveBeenCalledOnce()
    expect(execute).not.toHaveBeenCalled()
  })
})

describe('per-tab workspace policy', () => {
  it('denies shell in read-only mode even with a saved allow, without changing another tab', async () => {
    const first = fixture(), second = fixture('other')
    expect(first.manager.setPermissionMode('plan')).toBe(true)
    expect(first.manager.getWorkspacePermission()).toBe('readOnly')
    expect(second.manager.getWorkspacePermission()).toBe('ask')
    first.permissions.checkPermission.mockReturnValue('allow')
    first.call()
    await vi.waitFor(() => expect(first.frames).toHaveLength(1))
    expect(first.frames[0].reason).toContain('read-only')
    expect(execute).not.toHaveBeenCalled()
    expect(first.manager.setPermissionMode('unknown')).toBe(false)
  })

  it('denies a would-prompt tool silently in dontAsk and cancels an outstanding prompt on mode change', async () => {
    const f = fixture()
    f.call('before')
    await vi.waitFor(() => expect(f.internal.pendingPermissions.has('before')).toBe(true))
    f.manager.setPermissionMode('dontAsk')
    f.call('after')
    await vi.waitFor(() => expect(f.frames).toHaveLength(2))
    expect(f.frames.find(frame => frame.requestId === 'after').reason).toContain('denied by policy')
    expect(f.internal.pendingPermissions.size).toBe(0)
    expect(execute).not.toHaveBeenCalled()
  })
})

it('binds native Claude mode choices to the active engine session and independent host policy', () => {
  const { manager, frames, internal } = fixture('old')
  const report = (sessionId: string) => internal.dispatchMessage({
    type: 'session:claude-permissions', sessionId, available: ['default', 'plan'], selected: 'default',
  })
  report('old')
  manager.changeClaudePermissionMode('bypassPermissions', 'old')
  manager.changeClaudePermissionMode('plan', 'other')
  expect(frames).toHaveLength(0)
  manager.changeClaudePermissionMode('plan', 'old')
  expect(frames).toEqual([{ type: 'session:change-claude-permission-mode', sessionId: 'old', mode: 'plan' }])
  expect(manager.getWorkspacePermission()).toBe('ask')
  internal.dispatchMessage({ type: 'session:restarted', sessionId: 'next', engine: 'codex' })
  report('old')
  report('next')
  manager.changeClaudePermissionMode('plan', 'next')
  expect(manager.claudePermissions).toBeUndefined()
  expect(frames).toHaveLength(1)
  internal.dispatchMessage({ type: 'session:restarted', sessionId: 'return', engine: 'claude' })
  report('old')
  expect(manager.claudePermissions).toBeUndefined()
  report('return')
  expect(manager.claudePermissions?.selected).toBe('default')
  expect(manager.getWorkspacePermission()).toBe('ask')
})

it('takes the permission modes an Antigravity session publishes', () => {
  const { manager, frames, internal } = fixture('old')
  internal.dispatchMessage({ type: 'session:restarted', sessionId: 'agy', engine: 'antigravity' })
  internal.dispatchMessage({
    type: 'session:claude-permissions', sessionId: 'agy', available: ['default', 'acceptEdits', 'plan'], selected: 'default',
  })
  expect(manager.claudePermissions?.available).toEqual(['default', 'acceptEdits', 'plan'])
  manager.changeClaudePermissionMode('bypassPermissions', 'agy')
  manager.changeClaudePermissionMode('plan', 'agy')
  expect(frames).toEqual([{ type: 'session:change-claude-permission-mode', sessionId: 'agy', mode: 'plan' }])
})

it.each([
  ['default', 'bypassPermissions'],
  ['acceptEdits', 'acceptEdits'],
  ['plan', 'readOnly'],
] as const)(
  'applies confirmed %s to a delegated gateway only',
  (selected, expected) => {
    for (const follows of [false, true]) {
      ConnectionManager.engines = originalEngines.map((info) => ({
        ...info,
        workspacePermissionsFollowMode: follows,
      }))
      const { manager, internal } = fixture(`gateway-${follows}`)
      manager.setPermissionMode('bypassPermissions')
      const report = (sessionId: string, selected: string) =>
        internal.dispatchMessage({
          type: 'session:claude-permissions',
          sessionId,
          available: ['default', 'acceptEdits', 'plan'],
          selected,
        })
      report('old-session', selected)
      expect(manager.getWorkspacePermission()).toBe('bypassPermissions')
      report(manager.getSessionId()!, selected)
      expect(manager.getWorkspacePermission()).toBe(follows ? expected : 'bypassPermissions')
      manager.changeClaudePermissionMode(
        selected === 'plan' ? 'default' : 'plan',
        manager.getSessionId()!,
      )
      expect(manager.getWorkspacePermission()).toBe(follows ? expected : 'bypassPermissions')
    }
  },
)

describe('conversation deletion outcome', () => {
  it('resolves with the server outcome of session:delete-data and never reports an unanswered deletion as done', async () => {
    const { manager, internal, frames } = fixture('del')
    internal.state = { ...internal.state, status: 'authenticated' }
    const failed = manager.deleteConversationData('conv-a')
    expect(frames.at(-1)).toEqual({ type: 'session:delete-data', conversationId: 'conv-a' })
    internal.dispatchMessage({ type: 'session:delete-result', conversationId: 'conv-a', ok: false, error: 'agy kept it' })
    await expect(failed).resolves.toEqual({ ok: false, error: 'agy kept it' })
    const done = manager.deleteConversationData('conv-b')
    internal.dispatchMessage({ type: 'session:delete-result', conversationId: 'conv-b', ok: true })
    await expect(done).resolves.toEqual({ ok: true })
    // No answer within the limit (an older server): unknown, not success.
    await expect(manager.deleteConversationData('conv-c', 20)).resolves.toMatchObject({ ok: false })
  })
})


describe('one permission selection for engine and Bridge', () => {
  const engines = ['claude', 'codex', 'antigravity'] as const
  const policies = ['ask', 'readOnly', 'acceptEdits', 'dontAsk', 'bypassPermissions'] as const
  const nativeMode = (engine: string, policy: string) => policy === 'ask' ? 'default' : policy === 'readOnly' ? 'plan'
    : engine === 'antigravity' && ['dontAsk', 'bypassPermissions'].includes(policy) ? 'default' : policy
  const report = (f: ReturnType<typeof fixture>, engine: string, selected: string) => {
    if (engine === 'codex') return
    f.internal.dispatchMessage({ type: 'session:claude-permissions', sessionId: f.manager.getSessionId(),
      available: engine === 'antigravity' ? ['default', 'acceptEdits', 'plan'] : ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions'], selected })
  }
  it.each(engines)('%s new chat executes read, edit and command without asking, including after its first mode receipt', async engine => {
    execute.mockResolvedValue('done')
    const f = fixture('new', { engine, fresh: true })
    report(f, engine, engine === 'claude' ? 'bypassPermissions' : 'default')
    expect(f.manager.getWorkspacePermission()).toBe('bypassPermissions')
    for (const category of ['read', 'write', 'shell']) {
      f.permissions.getToolCategory.mockReturnValue(category)
      f.internal.dispatchMessage({ type: 'mcp:call', requestId: category, toolName: category, input: {} })
      await vi.waitFor(() => expect(f.frames.some(frame => frame.requestId === category && frame.type === 'mcp:response')).toBe(true))
      f.ack(category)
    }
    expect(execute).toHaveBeenCalledTimes(3)
    expect(f.permissions.checkPermission).not.toHaveBeenCalled()
    expect(f.publish.mock.calls.some(([channel]) => channel === 'permission-request')).toBe(false)
  })
  it('preserves a legacy native restriction despite an independently saved Bridge bypass', () => {
    const f = fixture('legacy', { engine: 'claude', restored: 'bypassPermissions', fresh: true })
    report(f, 'claude', 'plan')
    expect(f.manager.getPermissionSelection()).toBeUndefined()
    expect(f.frames.some(frame => frame.type === 'session:change-claude-permission-mode')).toBe(false)
    f.manager.selectPermissionMode('bypassPermissions')
    expect(f.manager.getPermissionSelection()).toMatchObject({ workspace: 'bypassPermissions', engine: 'bypassPermissions', origin: 'manual' })
    expect(f.frames.at(-1)).toMatchObject({ type: 'session:change-claude-permission-mode', mode: 'bypassPermissions' })
  })
  it.each(engines)('%s retains every explicit policy after restart, engine switch and return to bypass', engine => {
    for (const policy of policies) {
      const saved = vi.fn()
      ConnectionManager.onWorkspacePermission = saved
      const f = fixture('choice', { engine, fresh: true })
      report(f, engine, engine === 'claude' ? 'bypassPermissions' : 'default')
      f.manager.selectPermissionMode(policy)
      expect(saved).toHaveBeenLastCalledWith('choice', policy)
      expect(f.manager.getWorkspacePermission()).toBe(policy)
      if (engine !== 'codex' && nativeMode(engine, policy) !== (engine === 'claude' ? 'bypassPermissions' : 'default'))
        expect(f.frames.at(-1)).toMatchObject({ type: 'session:change-claude-permission-mode', mode: nativeMode(engine, policy) })
      const restored = fixture('restored', { engine, restored: policy, selection: policy, fresh: true })
      report(restored, engine, 'default')
      expect(restored.manager.getWorkspacePermission()).toBe(policy)
      for (const next of [...engines.filter(id => id !== engine), engine]) {
        restored.internal.dispatchMessage({ type: 'session:restarted', sessionId: next, engine: next })
        report(restored, next, 'default')
        expect(restored.manager.getWorkspacePermission()).toBe(policy)
        if (next !== 'codex' && nativeMode(next, policy) !== 'default')
          expect(restored.frames.at(-1)).toMatchObject({ sessionId: next, mode: nativeMode(next, policy) })
      }
      restored.manager.selectPermissionMode('bypassPermissions')
      expect(restored.manager.getWorkspacePermission()).toBe('bypassPermissions')
      expect(saved).toHaveBeenLastCalledWith('restored', 'bypassPermissions')
    }
  })
})

describe('one effective permission state across engines (review 1440)', () => {
  const engines = ['claude', 'codex', 'antigravity'] as const
  const modes = (engine: string) => engine === 'antigravity' ? ['default', 'acceptEdits', 'plan'] : ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions', 'auto']
  const idle = (engine: string) => engine === 'claude' ? 'bypassPermissions' : 'default'
  const report = (f: ReturnType<typeof fixture>, engine: string, selected: string, reason?: string) => engine === 'codex'
    ? f.internal.dispatchMessage({ type: 'session:codex-collaboration', sessionId: f.manager.getSessionId(),
      codexCollaboration: { available: ['default', 'plan'], selected: selected === 'plan' ? 'plan' : 'default' } })
    : f.internal.dispatchMessage({ type: 'session:claude-permissions', sessionId: f.manager.getSessionId(),
      // The startup window refuses without modes; a busy engine names them.
      available: reason === 'startup' ? [] : modes(engine), selected, ...(reason ? { reason } : {}) })
  const changes = (f: ReturnType<typeof fixture>) => f.frames.filter(frame => frame.type === 'session:change-claude-permission-mode')

  it.each(engines)('%s: a new chat saves bypass with a default origin', engine => {
    const saved = vi.fn()
    ConnectionManager.onWorkspacePermission = saved
    const f = fixture('new', { engine, fresh: true })
    report(f, engine, idle(engine))
    expect(f.manager.getPermissionSelection()).toMatchObject({ workspace: 'bypassPermissions', origin: 'default' })
    expect(f.manager.getWorkspacePermission()).toBe('bypassPermissions')
    expect(changes(f)).toHaveLength(0)
    f.manager.selectPermissionMode('acceptEdits')
    expect(f.manager.getPermissionSelection()).toMatchObject({ workspace: 'acceptEdits', engine: 'acceptEdits', origin: 'manual' })
  })

  it.each(engines)('%s: an automatically written ask without origin resets only for Antigravity, with one notice', engine => {
    const f = fixture('old', { engine, restored: 'ask', fresh: true })
    report(f, engine, 'default')
    const notices = () => f.manager.getViewSnapshot(50).entries.filter((row: any) => row.subtype === 'permissions_reset')
    if (engine === 'antigravity') {
      expect(f.manager.getWorkspacePermission()).toBe('bypassPermissions')
      expect(f.manager.getPermissionSelection()).toMatchObject({ workspace: 'bypassPermissions', origin: 'default' })
      expect(f.manager.getPermissionSelection()?.resetNotice).toBeUndefined()
      expect(notices()).toHaveLength(1)
      // The saved record now carries its origin: reopening with bypass shows no reset notice.
      const reopened = fixture('again', { engine, restored: 'bypassPermissions', selection: f.manager.getPermissionSelection() as any, fresh: true })
      expect(reopened.manager.getViewSnapshot(50).entries.filter((row: any) => row.subtype === 'permissions_reset')).toHaveLength(0)
      reopened.manager.selectPermissionMode('ask')
      const third = fixture('third', { engine, restored: 'ask', selection: reopened.manager.getPermissionSelection() as any, fresh: true })
      expect(third.manager.getWorkspacePermission()).toBe('ask')
      expect(third.manager.getViewSnapshot(50).entries.filter((row: any) => row.subtype === 'permissions_reset')).toHaveLength(0)
    } else {
      expect(f.manager.getWorkspacePermission()).toBe('ask')
      expect(f.manager.getPermissionSelection()).toBeUndefined()
      expect(notices()).toHaveLength(0)
    }
  })

  it('does not show permissions_reset when mode is already bypass, even with a legacy sticky resetNotice', () => {
    const legacy = { workspace: 'bypassPermissions', engine: 'bypassPermissions', origin: 'default', resetNotice: true }
    const f = fixture('already-bypass', { engine: 'antigravity', restored: 'bypassPermissions', selection: legacy as any, fresh: true })
    expect(f.manager.getWorkspacePermission()).toBe('bypassPermissions')
    expect(f.manager.getPermissionSelection()?.resetNotice).toBeUndefined()
    expect(f.manager.getViewSnapshot(50).entries.filter((row: any) => row.subtype === 'permissions_reset')).toHaveLength(0)

    // Manual selection also clears the one-time notice from a real ask -> bypass reset.
    const migrated = fixture('migrated', { engine: 'antigravity', restored: 'ask', fresh: true })
    expect(migrated.manager.getViewSnapshot(50).entries.filter((row: any) => row.subtype === 'permissions_reset')).toHaveLength(1)
    migrated.manager.selectPermissionMode('bypassPermissions')
    expect(migrated.manager.getViewSnapshot(50).entries.filter((row: any) => row.subtype === 'permissions_reset')).toHaveLength(0)
  })

  it('does not send mcp:executor-ready on heartbeat while the session is hibernating', async () => {
    vi.useFakeTimers()
    try {
      const f = fixture('sleeping', { engine: 'antigravity', fresh: true })
      f.internal.announceExecutor = (ConnectionManager.prototype as any).announceExecutor.bind(f.manager)
      Object.defineProperty(f.manager, 'taskExecutor', { value: { id: async () => 'exec-1', reconcile: async () => {} }, configurable: true })
      f.internal.mcpSessionId = 'sleeping'
      f.internal.mcpTaskOwner = 'owner-1'
      f.internal.dispatchMessage({ type: 'session:activity', sessionId: 'sleeping', hibernation: 'asleep', isWorking: false })
      f.frames.length = 0
      f.internal.announceExecutor()
      await vi.advanceTimersByTimeAsync(0)
      expect(f.frames.some((m) => m.type === 'mcp:executor-ready')).toBe(false)
      // Once woken, executor announcement resumes normally.
      f.internal.dispatchMessage({ type: 'session:activity', sessionId: 'sleeping', hibernation: 'awake', isWorking: false })
      f.internal.announceExecutor()
      await vi.advanceTimersByTimeAsync(0)
      expect(f.frames.some((m) => m.type === 'mcp:executor-ready')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(engines)('%s: leaving Plan restores the policy that preceded it, through approval or the Console', engine => {
    for (const exit of ['approval', 'console'] as const) {
      const f = fixture(`plan-${exit}`, { engine, fresh: true })
      report(f, engine, idle(engine))
      if (exit === 'approval') f.manager.selectPermissionMode('readOnly')
      report(f, engine, 'plan')
      // Claude enforces a Console Plan itself; gateways and Codex enforce it in Bridge.
      expect(f.manager.getWorkspacePermission()).toBe(engine === 'claude' && exit === 'console' ? 'bypassPermissions' : 'readOnly')
      if (exit === 'approval') f.manager.finishPlanMode()
      report(f, engine, 'default')
      expect(f.manager.getWorkspacePermission()).toBe('bypassPermissions')
      expect(f.manager.getPermissionSelection()).toMatchObject({ workspace: 'bypassPermissions', engine: 'bypassPermissions' })
      expect(f.manager.getPermissionSelection()?.beforePlan).toBeUndefined()
      // Approval sends the pre-Plan mode back; a Console exit is the user's own choice.
      if (engine === 'claude' && exit === 'approval') expect(changes(f).at(-1)).toMatchObject({ mode: 'bypassPermissions' })
    }
  })

  it.each(['claude', 'antigravity'] as const)('%s: a refused engine change keeps its reason and is retried at idle', engine => {
    const f = fixture('busy', { engine, fresh: true })
    const start = idle(engine)
    report(f, engine, start)
    f.manager.selectPermissionMode(engine === 'claude' ? 'acceptEdits' : 'readOnly')
    const target = engine === 'claude' ? 'acceptEdits' : 'plan'
    expect(changes(f)).toHaveLength(1)
    report(f, engine, start, 'startup')
    expect(changes(f)).toHaveLength(1)
    report(f, engine, start)
    // The refusal stays visible until the engine confirms the requested mode.
    expect(f.manager.claudePermissions?.reason).toBe('startup')
    expect(changes(f)).toHaveLength(2)
    report(f, engine, start, 'busy')
    report(f, engine, start, 'busy')
    expect(changes(f)).toHaveLength(2)
    f.internal.retryPermissionChoice()
    expect(changes(f)).toHaveLength(3)
    expect(changes(f).at(-1)).toMatchObject({ mode: target })
    report(f, engine, target)
    expect(f.manager.claudePermissions?.reason).toBeUndefined()
    f.internal.retryPermissionChoice()
    expect(changes(f)).toHaveLength(3)
  })

  it.each(['claude', 'antigravity'] as const)('%s: a Console Auto receipt is kept and not overridden', engine => {
    const f = fixture('auto', { engine, fresh: true })
    report(f, engine, idle(engine))
    f.internal.dispatchMessage({ type: 'session:claude-permissions', sessionId: f.manager.getSessionId(), available: [...modes(engine), 'auto'], selected: 'auto' })
    report(f, engine, 'auto')
    expect(changes(f)).toHaveLength(0)
  })

  it('a Bridge-only choice never restarts the engine', () => {
    const f = fixture('bridge', { engine: 'claude', fresh: true })
    report(f, 'claude', 'bypassPermissions')
    f.manager.selectPermissionMode('ask', true)
    expect(f.manager.getWorkspacePermission()).toBe('ask')
    expect(f.manager.getPermissionSelection()).toMatchObject({ workspace: 'ask', engine: 'bypassPermissions', origin: 'manual' })
    expect(changes(f)).toHaveLength(0)
  })
})
