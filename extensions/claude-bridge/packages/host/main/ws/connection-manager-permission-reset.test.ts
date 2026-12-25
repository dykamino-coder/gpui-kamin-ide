import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionConfig } from '../../shared/types'
import type { PermissionSelection } from '@kamin/bridge-contracts/permission-policy'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { ConnectionManager } from './kaminide-tab'
import { TabHooks } from '@kamin/bridge-client/host/tab-hooks'
const tabHooks = new TabHooks()

function makeWindow() {
  return {
    isDestroyed: () => false,
    webContents: { send: vi.fn() },
  } as any
}

function createManager(
  tabId: string,
  options?: { engine?: 'claude' | 'codex' | 'antigravity'; restored?: string; selection?: PermissionSelection },
) {
  const frames: any[] = []
  const manager = new ConnectionManager(
    { serverUrl: 'ws://synthetic', token: 'synthetic', engine: options?.engine } as ConnectionConfig,
    makeWindow(),
    tabId,
    undefined,
    options?.restored,
    options?.selection,
    tabHooks,
  )
  const internal = manager as any
  internal.session.link.adopt({ readyState: 1, bufferedAmount: 0, send: (raw: string) => frames.push(JSON.parse(raw)), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() })
  return { manager, internal, frames }
}

const resetNotices = (manager: ConnectionManager) =>
  manager.getViewSnapshot(50).entries.filter((row: any) => row.subtype === 'permissions_reset')

afterEach(() => {
  tabHooks.onWorkspacePermission = null
  vi.useRealTimers()
})

describe('Antigravity permission reset notice and hibernation heartbeat', () => {
  it('reads the same main rows for the ledger without copying streams or subagent history', () => {
    const { manager, internal } = createManager('ledger')
    internal.session.permissions.permissionResetNotice = true
    internal.session.dispatchMessage({ type: 'jsonl:entries', replay: true, entries: [
      { type: 'user', _pos: 5, uuid: 'new' },
      { type: 'user', _pos: 1, uuid: 'old' },
      { type: 'cost-state', _pos: 6 },
    ] })
    const snapshot = manager.getViewSnapshot(1)
    const streams = vi.spyOn(internal.session.history.streams, 'snapshot')
    internal.session.history.cachedSubagentEntries.push('worker', 'agent', 'worker', [{ type: 'user', uuid: 'sub' }])
    const agents = vi.spyOn(internal.session.history.cachedSubagentEntries, Symbol.iterator)
    const rows = manager.getChatEntries(1)
    expect(rows).toEqual(snapshot.entries)
    expect(rows.map(row => row.uuid)).toEqual(['new', 'permissions-reset:ledger'])
    expect(manager.getChatEntries().map(row => row.uuid)).toEqual(['old', 'new', 'permissions-reset:ledger'])
    expect(streams).not.toHaveBeenCalled()
    expect(agents).not.toHaveBeenCalled()
  })

  it('omits permissions_reset when legacy Antigravity mode is already bypassPermissions', () => {
    const { manager } = createManager('legacy-bypass', { engine: 'antigravity', restored: 'bypassPermissions' })
    expect(manager.getWorkspacePermission()).toBe('bypassPermissions')
    expect(manager.getPermissionSelection()).toMatchObject({
      workspace: 'bypassPermissions',
      engine: 'bypassPermissions',
      origin: 'default',
    })
    expect(resetNotices(manager)).toHaveLength(0)
  })

  it('ignores legacy sticky resetNotice when mode is already bypassPermissions', () => {
    const legacy = { workspace: 'bypassPermissions', engine: 'bypassPermissions', origin: 'default', resetNotice: true }
    const { manager } = createManager('sticky-bypass', {
      engine: 'antigravity',
      restored: 'bypassPermissions',
      selection: legacy as any,
    })
    expect(manager.getWorkspacePermission()).toBe('bypassPermissions')
    expect(manager.getPermissionSelection()?.resetNotice).toBeUndefined()
    expect(resetNotices(manager)).toHaveLength(0)
  })

  it('persists reset choice on authentication and does not re-notify on subsequent restarts', () => {
    let savedMode: string | undefined = 'ask'
    let savedSelection: PermissionSelection | undefined
    tabHooks.onWorkspacePermission = (_tab, mode) => {
      savedMode = mode
      savedSelection = first.manager.getPermissionSelection()
    }

    const first = createManager('unpersisted-restart', {
      engine: 'antigravity',
      restored: savedMode,
      selection: savedSelection,
    })
    expect(first.manager.getWorkspacePermission()).toBe('bypassPermissions')
    expect(resetNotices(first.manager)).toHaveLength(1)

    // Before authentication persists the migrated selection, another restart still sees legacy 'ask'.
    const beforeSave = createManager('before-save', {
      engine: 'antigravity',
      restored: savedMode,
      selection: savedSelection,
    })
    expect(resetNotices(beforeSave.manager)).toHaveLength(1)

    // Once session:created authenticates, onWorkspacePermission persists the migrated selection.
    first.internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', engine: 'antigravity' })
    expect(savedMode).toBe('bypassPermissions')
    expect(savedSelection).toMatchObject({ workspace: 'bypassPermissions', origin: 'default' })

    // Reopening after persistence never emits permissions_reset again.
    const afterSave = createManager('after-save', {
      engine: 'antigravity',
      restored: savedMode,
      selection: savedSelection,
    })
    expect(afterSave.manager.getWorkspacePermission()).toBe('bypassPermissions')
    expect(resetNotices(afterSave.manager)).toHaveLength(0)
  })

  it('does not send mcp:executor-ready on heartbeat while hibernating', async () => {
    vi.useFakeTimers()
    const { internal, frames } = createManager('sleeping', { engine: 'antigravity' })
    Object.defineProperty(internal.session.tools, 'tasks', {
      value: { id: async () => 'exec-1', reconcile: async () => {} },
      configurable: true,
    })
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 'sleeping' })
    internal.session.tools.mcp.sessionId = 'sleeping'
    internal.session.tools.mcp.owner = 'owner-1'

    internal.session.dispatchMessage({ type: 'session:activity', sessionId: 'sleeping', hibernation: 'asleep', isWorking: false })
    frames.length = 0
    internal.session.tools.mcp.announce()
    await vi.advanceTimersByTimeAsync(0)
    expect(frames.some((m) => m.type === 'mcp:executor-ready')).toBe(false)

    internal.session.dispatchMessage({ type: 'session:activity', sessionId: 'sleeping', hibernation: 'awake', isWorking: false })
    internal.session.tools.mcp.announce()
    await vi.advanceTimersByTimeAsync(0)
    expect(frames.some((m) => m.type === 'mcp:executor-ready')).toBe(true)
  })
})
