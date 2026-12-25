import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from '@kaminide/host-compat'
import type { ConnectionConfig } from '../../shared/types'
const fixture = vi.hoisted(() => ({
  local: vi.fn(),
  report: vi.fn(() => []),
  stop: vi.fn(),
  remoteStop: vi.fn(),
  clear: vi.fn(),
  refresh: vi.fn(),
}))
vi.mock('../sync/sync-client', () => ({ refreshComponents: fixture.refresh }))
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/tools/shell-background-panel', () => ({
  disposeBackgroundShells: vi.fn(),
  onLocalShellChange: () => () => {},
  clearLocalCompletedShells: fixture.clear,
  localBackgroundShellSnapshot: fixture.local,
  backgroundShellSnapshot: fixture.report,
  stopLocalBackgroundShell: fixture.stop,
  stopBackgroundShellForOwner: fixture.remoteStop,
}))
import { ConnectionManager } from './kaminide-tab'
const managers: ConnectionManager[] = []

function connected() {
  const publish = vi.fn()
  const frames: any[] = []
  const manager = new ConnectionManager(
    { serverUrl: 'ws://synthetic', token: 'synthetic', cwd: '/work' } as ConnectionConfig,
    { isDestroyed: () => false, webContents: { send: publish } } as unknown as BrowserWindow,
    'tab',
  )
  managers.push(manager)
  const internal = manager as any
  internal.session.connection.state = { status: 'authenticated' }
  internal.session.identity.conversationId = 'conversation'
  internal.session.link.adopt({
    readyState: 1,
    bufferedAmount: 0,
    send: (s: string) => frames.push(JSON.parse(s)),
    removeAllListeners: vi.fn(),
    on: vi.fn(),
    close: vi.fn(),
  })
  return { manager, frames, publish }
}

// Class: no message waits for, or is refused by, component publication. Expansion
// uses the server's current snapshot; publication only refreshes it in the background.
const MESSAGES = ['ordinary', '/compact', '/model gpt', '/etc/hosts what is this?', '/task arg', '  /pkg:nested/task']
const PUBLICATION: Record<string, () => Promise<void>> = {
  pending: () => new Promise<void>(() => {}),
  failing: () => Promise.reject(new Error('publication failed')),
  ok: () => Promise.resolve(),
}
it.each(Object.keys(PUBLICATION))('sends every message at once while publication is %s', async (state) => {
  const { manager, frames, publish } = connected()
  fixture.refresh.mockImplementation(PUBLICATION[state]!)
  MESSAGES.forEach((text, index) => manager.submitText(text, `id-${index}`))
  // Synchronous: in order, before any publication settles.
  expect(frames.filter((f) => f.type === 'session:submitText').map((f) => f.data)).toEqual(MESSAGES)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(publish.mock.calls.filter((call) => call[2]?.rejected)).toEqual([])
  // Freshness is a background refresh for slash text only; ordinary text keeps the zero-scan path.
  expect(fixture.refresh).toHaveBeenCalledTimes(MESSAGES.filter((text) => /^\s*\//.test(text)).length)
})

afterEach(() => {
  for (const manager of managers.splice(0)) manager.disconnect({ endSession: true })
  vi.clearAllMocks()
})
it.each([undefined, 'new-owner'])('routes legacy controls locally with server owner %s', (mcpTaskOwner) => {
  const publish = vi.fn()
  const frames: any[] = []
  const manager = new ConnectionManager(
    { serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    { webContents: { send: publish } } as unknown as BrowserWindow,
    'tab',
  )
  managers.push(manager)
  const internal = manager as any
  internal.session.link.adopt({
    readyState: 1,
    bufferedAmount: 0,
    send: (s: string) => frames.push(JSON.parse(s)),
    removeAllListeners: vi.fn(),
    on: vi.fn(),
    close: vi.fn(),
  })
  internal.session.dispatchMessage({
    type: 'session:created',
    sessionId: 's',
    mcpTaskOwner,
  })
  fixture.local.mockReturnValue([
    {
      id: 'shell:1',
      tool: 'PowerShell',
      command: 'legacy',
      startedAt: 1,
      running: true,
      output: 'Привет',
    },
  ])
  fixture.report.mockReturnValue([])
  manager.commandAction('list')
  expect(publish).toHaveBeenLastCalledWith(
    'commands:snapshot',
    'tab',
    expect.objectContaining({
      serverAvailable: false,
      commands: [expect.objectContaining({ id: 'shell:1' })],
    }),
  )
  manager.commandAction('output', 'shell:1')
  expect(publish).toHaveBeenLastCalledWith('commands:output', 'tab', {
    id: 'shell:1',
    output: 'Привет',
  })
  manager.commandAction('stop', 'shell:1')
  expect(fixture.stop).toHaveBeenCalledWith('tab', 'shell:1')
  expect(frames).toEqual([
    { type: 'session:workspace-permission', sessionId: 's', mode: 'bypassPermissions' },
    { type: 'commands:list' },
  ])
  internal.session.dispatchMessage({ type: 'commands:request' })
  expect(fixture.report).toHaveBeenCalledWith('tab', mcpTaskOwner)
  expect(frames.at(-1)).toMatchObject({
    type: 'commands:report',
    report: { shells: [] },
  })
  internal.session.dispatchMessage({
    type: 'commands:snapshot',
    snapshot: { sessionId: 's', commands: [] },
  })
  expect(publish.mock.lastCall?.[2].serverAvailable).toBe(true)
  const count = publish.mock.calls.length
  internal.session.dispatchMessage({
    type: 'commands:snapshot',
    snapshot: { sessionId: 'other', commands: [] },
  })
  expect(publish).toHaveBeenCalledTimes(count)
  manager.commandAction('clear')
  expect(fixture.clear).toHaveBeenCalledWith('tab')
  expect(frames.at(-1)).toEqual({ type: 'commands:clear' })
  manager.commandAction('stop', 'task')
  expect(frames.at(-1)).toEqual({ type: 'commands:stop', id: 'task' })
})

it('reuses Tools order until the cache changes and releases the previous transcript on compaction', () => {
  const { manager } = connected()
  const host = (manager as any).session
  const append = (pos: number) => host.dispatchMessage({ type: 'jsonl:entries', entries: [{
    _pos: pos, type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', id: 'read-' + pos }] },
  }] })
  const positions = () => manager.toolUsageEntries('Read').map(row => (row as { _pos: number })._pos)
  append(20)
  append(10)
  expect(positions()).toEqual([10, 20])
  const order = host.history.toolOrder
  expect(order).toEqual([1, 0])
  append(20)
  expect(positions()).toEqual([10, 20])
  expect(host.history.toolOrder).toBe(order)
  append(15)
  expect(positions()).toEqual([10, 15, 20])
  host.dispatchMessage({ type: 'jsonl:status', status: 'watching', compacted: true })
  expect(host.history.jsonlKeys.of).toBeNull()
  expect(host.history.toolOrder).toBeUndefined()
  expect(positions()).toEqual([])
  append(20)
  expect(positions()).toEqual([20])
})

it('reports command additions and the final empty transition without repeated empty frames', () => {
  const { manager, frames } = connected()
  const internal = manager as any
  internal.session.connection.state = { status: 'authenticated', sessionId: 's' }
  fixture.report.mockReturnValue([])
  internal.session.tools.reporter.report()
  expect(frames).toEqual([])
  internal.session.tools.mcp.calls.set('call', { toolName: 'Read', input: {} })
  internal.session.tools.reporter.report()
  expect(frames.at(-1)).toMatchObject({ type: 'commands:report', report: { calls: [{ id: 'call' }] } })
  internal.session.tools.mcp.calls.clear()
  internal.session.tools.reporter.report()
  expect(frames.at(-1)).toMatchObject({ type: 'commands:report', report: { calls: [], shells: [] } })
  expect(frames).toHaveLength(2)
  internal.session.tools.reporter.report()
  expect(frames).toHaveLength(2)
  internal.session.dispatchMessage({ type: 'commands:request' })
  expect(frames).toHaveLength(3)
})

it('tells a server it came back to which call still waits on its open permission card', () => {
  const { manager, frames } = connected()
  const internal = manager as any
  internal.session.connection.state = { status: 'authenticated', sessionId: 's' }
  internal.session.tools.mcp.calls.set('asked', { toolName: 'Bash', input: {} })
  internal.session.tools.mcp.calls.set('running', { toolName: 'Bash', input: {} })
  internal.session.tools.mcp.permissions.set('asked', () => {})
  internal.session.dispatchMessage({ type: 'commands:request' })
  expect(frames.at(-1).report.calls).toEqual([{ id: 'asked', output: '', waiting: true }, { id: 'running', output: '' }])
})
