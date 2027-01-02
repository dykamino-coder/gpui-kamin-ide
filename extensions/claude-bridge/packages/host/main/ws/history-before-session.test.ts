// A page of the history asked while the chat still starts, or over a connection that goes:
// the server answers it once the session is there, and the start itself is left alone.
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'

const managers: ConnectionManager[] = []
afterEach(() => { managers.splice(0).forEach(m => m.dispose()); vi.useRealTimers() })

const older = { type: 'jsonl:segment-request', fromTs: '', toTs: '', beforePos: 3000, paged: true }
const archived = { type: 'jsonl:segment-request', fromTs: '2026-12-01', toTs: '2026-12-02', paged: true }
const rows = [{ uuid: 'a', type: 'user', _pos: 2000 }]

/** A chat whose socket just opened: the server has not accepted its session yet. */
function starting(held: unknown[] = []) {
  vi.useFakeTimers()
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as any,
    { isDestroyed: () => false, webContents: { send: publish } } as any, 'tab')
  managers.push(manager)
  const { session } = manager as any
  session.history.mirror = { readRange: async () => held, close: async () => {} }
  const open = () => {
    const sent: any[] = []
    const socket = { readyState: 1, send: (frame: string) => sent.push(JSON.parse(frame)), removeAllListeners() {}, on() {}, close: vi.fn() }
    session.link.adopt(socket)
    session.enterState({ status: 'connected' })
    return { socket, asked: () => sent.filter(frame => frame.type === 'jsonl:segment-request'), sent }
  }
  const accepted = (sessionId = 'one') => session.dispatchMessage({ type: 'session:created', sessionId })
  const pages = (channel = 'jsonl:older-page') => publish.mock.calls.filter(call => call[0] === channel).map(call => call[2])
  return { manager, session, open, accepted, pages }
}

it('an older page asked before the session is accepted waits for it', async () => {
  const f = starting(), socket = f.open()
  await f.manager.loadOlderPage(3000, 10)
  expect(socket.asked()).toEqual([])
  expect(f.pages()).toEqual([])
  f.accepted()
  expect(socket.asked()).toEqual([older])
  f.session.dispatchMessage({ type: 'jsonl:segment-response', fromTs: '', toTs: '', beforePos: 3000, nextPos: 2000, records: rows })
  expect(f.pages()).toEqual([expect.objectContaining({ beforePos: 3000, records: rows })])
})

it('what the local copy holds is not waited for', async () => {
  const f = starting(rows), socket = f.open()
  await f.manager.loadOlderPage(3000, 10)
  expect(f.pages()).toEqual([expect.objectContaining({ beforePos: 3000, records: rows })])
  f.accepted()
  expect(socket.asked()).toEqual([])
})

it('an archived segment asked before the session is accepted waits for it', () => {
  const f = starting(), socket = f.open()
  f.manager.loadSegment('2026-12-01', '2026-12-02')
  expect(socket.asked()).toEqual([])
  f.accepted()
  expect(socket.asked()).toEqual([archived])
})

it('what a lost connection left unanswered is asked once over the next one', async () => {
  const f = starting(), first = f.open()
  f.accepted()
  await f.manager.loadOlderPage(3000, 10)
  f.manager.loadSegment('2026-12-01', '2026-12-02')
  await f.manager.loadOlderPage(9000, 10)
  f.session.dispatchMessage({ type: 'jsonl:segment-response', fromTs: '', toTs: '', beforePos: 9000, nextPos: 8000, records: rows })
  expect(first.asked()).toHaveLength(3)
  const second = f.open()
  expect(second.asked()).toEqual([])
  f.accepted('two')
  f.accepted('two')
  expect(second.asked()).toEqual([older, archived])
})

it('a chat that is disconnected answers what it was asked', async () => {
  const f = starting()
  f.open()
  await f.manager.loadOlderPage(3000, 10)
  f.manager.disconnect()
  await vi.waitFor(() => expect(f.pages()).toEqual([expect.objectContaining({ beforePos: 3000, records: [], unavailable: true })]))
})

it('positions of the conversation left are not asked of the next one', async () => {
  const f = starting(), socket = f.open()
  await f.manager.loadOlderPage(3000, 10)
  f.session.history.resetForNewConversation(true)
  f.accepted()
  expect(socket.asked()).toEqual([])
})

it('a key typed in the console before the session is accepted does not go out', () => {
  const f = starting(), socket = f.open()
  expect(f.manager.sendInput('a')).toBe(false)
  f.accepted()
  expect(f.manager.sendInput('b')).toBe(true)
  expect(socket.sent.filter(frame => frame.type === 'session:input')).toEqual([{ type: 'session:input', data: 'b' }])
})
