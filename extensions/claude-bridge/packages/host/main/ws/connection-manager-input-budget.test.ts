import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'

// The page refuses a message larger than the server's input budget before it
// leaves the input. The budget is the server's own, told in session:created,
// and the page sees it in the tab's connection state; a reconnect keeps it.

const managers: ConnectionManager[] = []
afterEach(() => managers.splice(0).forEach((m) => m.dispose()))

it('carries the input budget the server reports into the connection state', () => {
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as any,
    { webContents: { send: publish } } as any, 'tab')
  managers.push(manager)
  const internal = manager as any
  internal.session.link.adopt({ readyState: 1, send: vi.fn(), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() })
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', inputBytes: 4194304 })
  expect(manager.getState().inputBytes).toBe(4194304)
  const states = publish.mock.calls.filter(([channel]) => channel === 'connection-state-changed').map(([, , s]) => s)
  expect(states.at(-1)).toMatchObject({ status: 'connected', inputBytes: 4194304 })
  internal.session.setState({ status: 'connecting' })
  expect(manager.getState().inputBytes).toBe(4194304)
  // An older server says nothing: the last known budget stays; garbage is ignored.
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 's2', inputBytes: 'big' })
  expect(manager.getState().inputBytes).toBe(4194304)
})
