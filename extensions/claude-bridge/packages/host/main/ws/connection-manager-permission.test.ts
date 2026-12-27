import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from '@kaminide/host-compat'
import type { ConnectionConfig, PermissionDecision } from '../../shared/types'
import { clearUserDenyRuleCache } from '../mcp/user-deny-rules'

const execute = vi.hoisted(() => vi.fn())
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: execute }))
import { ConnectionManager } from './kaminide-tab'
import * as vscode from 'vscode'
import { TabHooks } from '@kamin/bridge-client/host/tab-hooks'
const tabHooks = new TabHooks()

const managers: ConnectionManager[] = []
const originalEngines = tabHooks.engines
afterEach(() => {
  for (const manager of managers.splice(0)) manager.dispose()
  tabHooks.engines = originalEngines
  tabHooks.onWorkspacePermission = null
  vi.clearAllMocks()
})

function fixture(tab = 'parent', options?: { engine?: string; restored?: string; selection?: string; fresh?: boolean }) {
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic', engine: options?.engine } as ConnectionConfig,
    { webContents: { send: publish } } as unknown as BrowserWindow, tab, undefined, options?.restored, options?.selection, tabHooks)
  managers.push(manager)
  const frames: any[] = []
  const policies: any[] = [], commands: any[] = []
  const socket = { readyState: 1, bufferedAmount: 0, send: (frame: string) => {
    const message = JSON.parse(frame)
    ;(message.type === 'session:workspace-permission' ? policies : message.type === 'commands:report' ? commands : frames).push(message)
  }, removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() }
  const internal = manager as any
  // These tests exercise legacy calls; durable executor/journal behaviour has
  // its own disk-backed fixture in mcp-executor-journal.test.ts.
  internal.session.link.adopt(socket)
  internal.session.dispatchMessage({ type: 'session:created', sessionId: tab })
  if (!options?.fresh) manager.setPermissionMode('ask')
  const permissions = {
    getToolCategory: vi.fn(() => 'shell'), checkPermission: vi.fn(() => 'ask'), setSessionPermission: vi.fn(),
  }
  internal.session.tools.rules = permissions
  const call = (id = 'request', taskOwner?: string) => internal.session.dispatchMessage({ type: 'mcp:call', requestId: id, toolName: 'Bash', input: {}, taskOwner })
  const ack = (id = 'request', accepted = true) => internal.session.dispatchMessage({ type: 'mcp:result-ack', sessionId: tab, requestId: id, accepted })
  const terminal = () => publish.mock.calls.filter(([channel, , payload]) => channel === 'mcp-activity' && payload.status !== 'pending')
  return { manager, internal, frames, policies, commands, socket, publish, permissions, call, ack, terminal }
}

describe('workspace policy transport', () => {
  it.each(['ask', 'readOnly', 'acceptEdits', 'dontAsk', 'bypassPermissions'] as const)(
    'sends %s on create, live selection and resume', async mode => {
      const f = fixture('policy', { fresh: true })
      // Leave the fixture's authenticated session as a real reconnect does.
      f.internal.session.setState({ status: 'connected' })
      f.manager.setPermissionMode(mode)
      await f.internal.session.start.begin(f.socket)
      expect(f.frames.find(frame => frame.type === 'session:create')).toMatchObject({ workspacePermission: mode })
      // A choice after create was sent still reaches the first authenticated turn.
      f.manager.setPermissionMode('readOnly')
      f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 'policy-new' })
      expect(f.policies.at(-1)).toEqual({ type: 'session:workspace-permission', sessionId: 'policy-new', mode: 'readOnly' })
      f.manager.setPermissionMode(mode)
      expect(f.policies.at(-1)).toEqual({ type: 'session:workspace-permission', sessionId: 'policy-new', mode })
      f.internal.session.identity.conversationId = 'policy-thread'
      f.internal.session.history.getMirrorCursor = async () => null
      await f.internal.session.start.begin(f.socket)
      expect(f.frames.find(frame => frame.type === 'session:resume')).toMatchObject({ workspacePermission: mode })
    },
  )
})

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
    expect(f.internal.session.tools.mcp.permissions.size).toBe(1)
    expect(execute).not.toHaveBeenCalled()
    const late = f.internal.session.tools.mcp.permissions.get('request')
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
    expect(f.internal.session.tools.mcp.permissions.size).toBe(0)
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
    expect(a.internal.session.tools.mcp.permissions.size).toBe(1)
  })

  it.each(['disconnect', 'socket-close'])('keeps a pending approval through %s and the reattach of the same session; Allow runs once', async action => {
    const f = fixture()
    f.call()
    const pending = f.internal.session.tools.mcp.permissions.get('request')
    if (action === 'disconnect') f.manager.disconnect()
    else f.internal.session.setState({ status: 'disconnected' }) // websocket close handler
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(f.internal.session.tools.mcp.permissions.get('request')).toBe(pending)
    expect(f.publish.mock.calls.filter(([channel]) => channel === 'permission-resolved')).toHaveLength(0)
    f.internal.session.link.adopt(f.socket)
    f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 'parent' })
    // The server still holds the call and offers it again: one call, one card.
    f.internal.session.dispatchMessage({ type: 'session:open-requests', elicitations: [], mcpCalls: ['request'] })
    f.call()
    expect(f.internal.session.tools.mcp.permissions.size).toBe(1)
    f.manager.respondPermission('request', 'allow_once')
    await vi.waitFor(() => expect(f.frames).toHaveLength(1))
    expect(f.frames[0]).toMatchObject({ type: 'mcp:response', requestId: 'request' })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(f.permissions.setSessionPermission).not.toHaveBeenCalled()
  })

  it('closes a pending approval the server no longer holds after the reattach, with the connection reason', async () => {
    const f = fixture()
    f.call()
    f.internal.session.setState({ status: 'disconnected' })
    f.internal.session.link.adopt(f.socket)
    f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 'parent' })
    f.internal.session.dispatchMessage({ type: 'session:open-requests', elicitations: [], mcpCalls: [] })
    await vi.waitFor(() => expect(f.frames).toHaveLength(1))
    expect(f.frames[0].reason).toBe('Permission request cancelled: connection disconnected')
    expect(f.internal.session.tools.mcp.permissions.size).toBe(0)
    expect(f.publish.mock.calls.filter(([channel]) => channel === 'permission-resolved').map(([, , payload]) => payload))
      .toEqual([{ requestId: 'request', closed: 'connection-lost' }])
    f.ack()
    await vi.waitFor(() => expect(f.manager.hasPendingMcp('request')).toBe(false))
    expect(execute).not.toHaveBeenCalled()
    expect(f.permissions.setSessionPermission).not.toHaveBeenCalled()
  })
  it.each(['dispose', 'replacement'])('reconciles a pending prompt on %s without a late execution or duplicate terminal outcome', async action => {
    const f = fixture()
    f.call()
    const late = f.internal.session.tools.mcp.permissions.get('request')
    if (action === 'dispose') f.manager.dispose()
    else f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 'replacement' })
    late('allow_session')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(f.internal.session.tools.mcp.permissions.size).toBe(0)
    expect(f.manager.hasPendingMcp('request')).toBe(false)
    expect(f.terminal()).toHaveLength(1)
    expect(f.terminal()[0]![2]).toMatchObject({ requestId: 'request', status: 'denied', result: 'MCP call cancelled: session ended' })
    expect(f.frames).toHaveLength(0)
    expect(execute).not.toHaveBeenCalled()
    expect(f.permissions.setSessionPermission).not.toHaveBeenCalled()
  })

  it('only the owning task can cancel an approval, with a cancellation reason', async () => {
    const f = fixture()
    f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 'parent', mcpTaskOwner: 'owner' })
    f.call('request', 'owner')
    f.internal.session.dispatchMessage({ type: 'mcp:cancel', requestId: 'request', taskOwner: 'other' })
    expect(f.internal.session.tools.mcp.permissions.size).toBe(1)
    f.internal.session.dispatchMessage({ type: 'mcp:cancel', requestId: 'request', taskOwner: 'owner' })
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
    f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 'replacement' })
    f.call()
    output('late old output')
    expect(f.internal.session.tools.mcp.calls.get('request').output).toBeUndefined()
    complete('late old result')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(f.internal.session.tools.mcp.permissions.size).toBe(1)
    expect(f.frames).toHaveLength(0)
    expect(f.terminal()).toHaveLength(1)
    f.manager.respondPermission('request', 'deny')
    await vi.waitFor(() => expect(f.frames).toHaveLength(1))
    expect(f.frames[0]).toMatchObject({ sessionId: 'replacement', reason: 'User denied permission' })
    f.internal.session.dispatchMessage({ type: 'mcp:result-ack', sessionId: 'replacement', requestId: 'request', accepted: true })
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
    else if (action === 'replacement') f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 'replacement' })
    else f.internal.session.dispatchMessage({ type: 'mcp:cancel', requestId: 'request' })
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
    expect(f.internal.session.tools.mcp.permissions.size).toBe(0)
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
    await vi.waitFor(() => expect(f.internal.session.tools.mcp.permissions.has('before')).toBe(true))
    f.manager.setPermissionMode('dontAsk')
    f.call('after')
    await vi.waitFor(() => expect(f.frames).toHaveLength(2))
    expect(f.frames.find(frame => frame.requestId === 'after').reason).toContain('denied by policy')
    expect(f.internal.session.tools.mcp.permissions.size).toBe(0)
    expect(execute).not.toHaveBeenCalled()
  })
})

it('binds native Claude mode choices to the active engine session and independent host policy', () => {
  const { manager, frames, internal } = fixture('old')
  const report = (sessionId: string) => internal.session.dispatchMessage({
    type: 'session:claude-permissions', sessionId, available: ['default', 'plan'], selected: 'default',
  })
  report('old')
  manager.changeClaudePermissionMode('bypassPermissions', 'old')
  manager.changeClaudePermissionMode('plan', 'other')
  expect(frames).toHaveLength(0)
  manager.changeClaudePermissionMode('plan', 'old')
  expect(frames).toEqual([{ type: 'session:change-claude-permission-mode', sessionId: 'old', mode: 'plan' }])
  expect(manager.getWorkspacePermission()).toBe('ask')
  internal.session.dispatchMessage({ type: 'session:restarted', sessionId: 'next', engine: 'codex' })
  report('old')
  report('next')
  manager.changeClaudePermissionMode('plan', 'next')
  expect(manager.claudePermissions).toBeUndefined()
  expect(frames).toHaveLength(1)
  internal.session.dispatchMessage({ type: 'session:restarted', sessionId: 'return', engine: 'claude' })
  report('old')
  expect(manager.claudePermissions).toBeUndefined()
  report('return')
  expect(manager.claudePermissions?.selected).toBe('default')
  expect(manager.getWorkspacePermission()).toBe('ask')
})

it('takes the permission modes an Antigravity session publishes', () => {
  const { manager, frames, internal } = fixture('old')
  internal.session.dispatchMessage({ type: 'session:restarted', sessionId: 'agy', engine: 'antigravity' })
  internal.session.dispatchMessage({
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
      tabHooks.engines = originalEngines.map((info) => ({
        ...info,
        workspacePermissionsFollowMode: follows,
      }))
      const { manager, internal } = fixture(`gateway-${follows}`)
      manager.setPermissionMode('bypassPermissions')
      const report = (sessionId: string, selected: string) =>
        internal.session.dispatchMessage({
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
    internal.session.connection.state = { ...internal.session.connection.state, status: 'authenticated' }
    const failed = manager.deleteConversationData('conv-a')
    expect(frames.at(-1)).toEqual({ type: 'session:delete-data', conversationId: 'conv-a' })
    internal.session.dispatchMessage({ type: 'session:delete-result', conversationId: 'conv-a', ok: false, error: 'agy kept it' })
    await expect(failed).resolves.toEqual({ ok: false, error: 'agy kept it' })
    const done = manager.deleteConversationData('conv-b')
    internal.session.dispatchMessage({ type: 'session:delete-result', conversationId: 'conv-b', ok: true })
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
    f.internal.session.dispatchMessage({ type: 'session:claude-permissions', sessionId: f.manager.getSessionId(),
      available: engine === 'antigravity' ? ['default', 'acceptEdits', 'plan'] : ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions'], selected })
  }
  it.each(engines)('%s new chat executes read, edit and command without asking, including after its first mode receipt', async engine => {
    execute.mockResolvedValue('done')
    const f = fixture('new', { engine, fresh: true })
    report(f, engine, engine === 'claude' ? 'bypassPermissions' : 'default')
    expect(f.manager.getWorkspacePermission()).toBe('bypassPermissions')
    for (const category of ['read', 'write', 'shell']) {
      f.permissions.getToolCategory.mockReturnValue(category)
      f.internal.session.dispatchMessage({ type: 'mcp:call', requestId: category, toolName: category, input: {} })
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
      tabHooks.onWorkspacePermission = saved
      const f = fixture('choice', { engine, fresh: true })
      report(f, engine, engine === 'claude' ? 'bypassPermissions' : 'default')
      f.manager.selectPermissionMode(policy)
      if (engine !== 'codex' && nativeMode(engine, policy) !== (engine === 'claude' ? 'bypassPermissions' : 'default')) {
        expect(f.frames.at(-1)).toMatchObject({ type: 'session:change-claude-permission-mode', mode: nativeMode(engine, policy) })
        // Both layers change together, when the engine runs the new mode.
        expect(f.manager.permissionPending()).toBe(true)
        report(f, engine, nativeMode(engine, policy))
      }
      expect(f.manager.permissionPending()).toBe(false)
      expect(saved).toHaveBeenLastCalledWith('choice', policy)
      expect(f.manager.getWorkspacePermission()).toBe(policy)
      const restored = fixture('restored', { engine, restored: policy, selection: policy, fresh: true })
      report(restored, engine, 'default')
      expect(restored.manager.getWorkspacePermission()).toBe(policy)
      for (const next of [...engines.filter(id => id !== engine), engine]) {
        restored.internal.session.dispatchMessage({ type: 'session:restarted', sessionId: next, engine: next })
        report(restored, next, 'default')
        expect(restored.manager.getWorkspacePermission()).toBe(policy)
        if (next !== 'codex' && nativeMode(next, policy) !== 'default')
          expect(restored.frames.at(-1)).toMatchObject({ sessionId: next, mode: nativeMode(next, policy) })
      }
      restored.manager.selectPermissionMode('bypassPermissions')
      report(restored, engine, nativeMode(engine, 'bypassPermissions'))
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
    ? f.internal.session.dispatchMessage({ type: 'session:codex-collaboration', sessionId: f.manager.getSessionId(),
      codexCollaboration: { available: ['default', 'plan'], selected: selected === 'plan' ? 'plan' : 'default' } })
    : f.internal.session.dispatchMessage({ type: 'session:claude-permissions', sessionId: f.manager.getSessionId(),
      // The startup window refuses without modes; a busy engine names them.
      available: reason === 'startup' ? [] : modes(engine), selected, ...(reason ? { reason } : {}) })
  const changes = (f: ReturnType<typeof fixture>) => f.frames.filter(frame => frame.type === 'session:change-claude-permission-mode')

  it.each(engines)('%s: a new chat saves bypass with a default origin', engine => {
    const saved = vi.fn()
    tabHooks.onWorkspacePermission = saved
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

  it.each(engines)('%s: leaving Plan restores the policy that preceded it, through approval or the Console', engine => {
    for (const exit of ['approval', 'console'] as const) {
      const f = fixture(`plan-${exit}`, { engine, fresh: true })
      report(f, engine, idle(engine))
      if (exit === 'approval') f.manager.selectPermissionMode('readOnly')
      report(f, engine, 'plan')
      if (exit === 'approval' && engine === 'codex') expect(f.frames).toContainEqual({ type: 'session:codex-collaboration', mode: 'plan', sessionId: f.manager.getSessionId() })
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
    f.internal.session.permissions.retryPermissionChoice()
    expect(changes(f)).toHaveLength(3)
    expect(changes(f).at(-1)).toMatchObject({ mode: target })
    report(f, engine, target)
    expect(f.manager.claudePermissions?.reason).toBeUndefined()
    f.internal.session.permissions.retryPermissionChoice()
    expect(changes(f)).toHaveLength(3)
  })

  it.each(engines)('%s: a Console choice the engine refuses changes nothing alone and stays pending', engine => {
    const f = fixture('refused', { engine, fresh: true })
    const start = idle(engine)
    report(f, engine, start)
    const before = f.manager.getWorkspacePermission()
    const choice = engine === 'claude' ? 'acceptEdits' : 'readOnly'
    f.manager.selectPermissionMode(choice)
    if (engine === 'codex') {
      // No session modes to restart for: the choice is Bridge's at once.
      expect(f.manager.getWorkspacePermission()).toBe(choice)
      expect(f.manager.permissionPending()).toBe(false)
      return
    }
    const target = engine === 'claude' ? 'acceptEdits' : 'plan'
    expect(f.manager.getWorkspacePermission()).toBe(before)
    expect(f.manager.permissionPending()).toBe(true)
    report(f, engine, start, 'Claude must be idle at an empty prompt.')
    expect(f.manager.getWorkspacePermission()).toBe(before)
    expect(f.manager.permissionPending()).toBe(true)
    f.internal.session.permissions.retryPermissionChoice()
    expect(changes(f).at(-1)).toMatchObject({ mode: target })
    report(f, engine, target)
    expect(f.manager.getWorkspacePermission()).toBe(choice)
    expect(f.manager.permissionPending()).toBe(false)
  })

  // Nothing will confirm a mode the engine never offered: the choice would stay
  // pending for good and Bridge's tools would never take it.
  it.each(['claude', 'antigravity'] as const)('%s: a Console choice before the engine reported its modes applies to Bridge tools at once', engine => {
    const f = fixture('unreported', { engine, fresh: true })
    const choice = engine === 'claude' ? 'acceptEdits' : 'readOnly'
    f.manager.selectPermissionMode(choice)
    expect(f.manager.getWorkspacePermission()).toBe(choice)
    expect(f.manager.permissionPending()).toBe(false)
  })

  it.each(['claude', 'antigravity'] as const)('%s: a Console Auto receipt is kept and not overridden', engine => {
    const f = fixture('auto', { engine, fresh: true })
    report(f, engine, idle(engine))
    f.internal.session.dispatchMessage({ type: 'session:claude-permissions', sessionId: f.manager.getSessionId(), available: [...modes(engine), 'auto'], selected: 'auto' })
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

  it.each(['claude', 'antigravity'] as const)(
    'switching from %s to codex preserves codexCollaboration instead of wiping it',
    (fromEngine) => {
      const f = fixture(`switch-${fromEngine}`, { engine: fromEngine, fresh: true })
      const nextSessionId = 'codex-session-after-switch'
      f.internal.session.dispatchMessage({
        type: 'session:restarted',
        sessionId: nextSessionId,
        engine: 'codex',
        engineSwitch: true,
        codexCollaboration: { available: ['default', 'plan'], selected: 'default' },
      })
      expect(f.manager.getEngine()).toBe('codex')
      expect(f.manager.codexCollaboration).toEqual({ available: ['default', 'plan'], selected: 'default' })
      f.frames.length = 0
      f.manager.changeCodexCollaboration('plan', nextSessionId)
      expect(f.frames).toContainEqual({ type: 'session:codex-collaboration', mode: 'plan', sessionId: nextSessionId })
    },
  )

  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s enforces ~/.kbridge/settings.json permissions.deny identically through ConnectionManager in bypassPermissions',
    async (engine) => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-home-deny-'))
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-cwd-deny-'))
      const homeSpy = vi.spyOn(os, 'homedir').mockReturnValue(home)
      try {
        fs.mkdirSync(path.join(home, '.kbridge'), { recursive: true })
        fs.writeFileSync(
          path.join(home, '.kbridge', 'settings.json'),
          JSON.stringify({ permissions: { deny: ['Read(secret.txt)', 'Edit(.env)', 'Bash(rm:*)'] } }),
          'utf8',
        )
        clearUserDenyRuleCache()
        const f = fixture(`home-deny-${engine}`, { engine, fresh: true })
        f.internal.session.config.cwd = cwd
        execute.mockResolvedValue('ok')

        const deniedCalls: Array<[string, string, Record<string, unknown>, string]> = [
          ['d-read', 'Read', { file_path: path.join(cwd, 'secret.txt') }, 'Read(secret.txt)'],
          ['d-grep', 'Grep', { path: path.join(cwd, 'secret.txt'), pattern: 'x' }, 'Read(secret.txt)'],
          ['d-glob', 'Glob', { pattern: 'secret.txt' }, 'Read(secret.txt)'],
          ['d-write', 'Write', { file_path: path.join(cwd, '.env'), content: 'A=1' }, 'Edit(.env)'],
          ['d-bash', 'Bash', { command: 'echo ok && rm -rf /tmp/x' }, 'Bash(rm:*)'],
          ['d-lsp', 'LspHover', { file_path: path.join(cwd, 'secret.txt'), line: 1, character: 1 }, 'Read(secret.txt)'],
          ['d-edit-read', 'Edit', { file_path: path.join(cwd, 'secret.txt') }, 'Read(secret.txt)'],
          ['d-cat', 'Bash', { command: 'echo ok; cat secret.txt' }, 'Read(secret.txt)'],
          ['d-ps', 'PowerShell', { command: 'Write-Host ok; Get-Content secret.txt' }, 'Read(secret.txt)'],
          ['d-ps-rm', 'PowerShell', { command: 'Write-Host ok | rm ./tmp' }, 'Bash(rm:*)'],
        ]
        for (const [requestId, toolName, input, expectedRule] of deniedCalls) {
          f.frames.length = 0
          f.internal.session.dispatchMessage({ type: 'mcp:call', requestId, toolName, input })
          await vi.waitFor(() =>
            expect(f.frames).toContainEqual(
              expect.objectContaining({
                type: 'mcp:denied',
                requestId,
                reason: `Permission denied by user deny rule: ${expectedRule}`,
              }),
            ),
          )
        }
        expect(execute).not.toHaveBeenCalled()

        f.frames.length = 0
        f.internal.session.dispatchMessage({
          type: 'mcp:call',
          requestId: 'a-read',
          toolName: 'Read',
          input: { file_path: path.join(cwd, 'public.txt') },
        })
        await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
      } finally {
        homeSpy.mockRestore()
        clearUserDenyRuleCache()
        fs.rmSync(home, { recursive: true, force: true })
        fs.rmSync(cwd, { recursive: true, force: true })
      }
    },
  )
})
