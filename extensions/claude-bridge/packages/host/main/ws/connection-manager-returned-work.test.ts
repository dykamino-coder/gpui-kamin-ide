// A turn can end while its chat has no connection. What the page remembers of
// it is marked as unconfirmed before the chat shows as connected again, until
// the server has said whether the chat works, or has nothing to say of it.
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'

const managers: ConnectionManager[] = []
afterEach(() => { managers.splice(0).forEach(m => m.dispose()); vi.useRealTimers() })

function chat(before: object, created: object = {}) {
  vi.useFakeTimers()
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as any, { webContents: { send: publish } } as any, 'tab')
  managers.push(manager)
  const { session } = manager as any
  const socket = () => ({ readyState: 1, send: vi.fn(), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() })
  const says = (frame: object) => session.dispatchMessage({ sessionId: 'live', ...frame })
  session.link.adopt(socket())
  says({ type: 'session:created' })
  says({ type: 'session:activity', hookDriven: true, ...before })
  session.link.adopt(null)
  session.connection.state = { status: 'connecting' }
  publish.mockClear()
  session.link.adopt(socket())
  says({ type: 'session:created', reattached: true, ...created })
  /** What the page was told since the last look: the state of the chat, and its work. */
  const told = () => publish.mock.calls.splice(0).flatMap(([channel, , d]) =>
    channel === 'connection-state-changed' ? [d.status]
      : channel === 'session:activity' ? [`${d.isWorking ? 'works' : 'idle'}${d.unconfirmed ? '?' : ''}`] : [])
  return { says, told }
}
const works = { isWorking: true, promptReady: false }
const link = { type: 'session:activity', hookDriven: true, cliLink: null }
const held = { type: 'session:open-requests', elicitations: [], mcpCalls: [] }

it.each([true, false])('is unconfirmed until the server says it: still works %s', isWorking => {
  const { says, told } = chat(works)
  expect(told()).toEqual(['works?', 'connected'])
  says(link) // speaks of something else
  expect(told()).toEqual(['works?'])
  says({ type: 'session:activity', hookDriven: true, isWorking, promptReady: !isWorking })
  expect(told()).toEqual([isWorking ? 'works' : 'idle'])
  says(held)
  vi.advanceTimersByTime(5000)
  expect(told()).toEqual([])
})

it('is not lost when the server has nothing to say of it', () => {
  const ended = chat(works)
  ended.told()
  ended.says(held)
  expect(ended.told()).toEqual(['works'])
  const silent = chat(works) // an older server sends no list
  silent.told()
  vi.advanceTimersByTime(1000)
  expect(silent.told()).toEqual(['works'])
})

it('an idle chat has nothing to confirm', () => {
  const { says, told } = chat({ isWorking: false, promptReady: true })
  says(held)
  expect(told()).toEqual(['connected'])
})
