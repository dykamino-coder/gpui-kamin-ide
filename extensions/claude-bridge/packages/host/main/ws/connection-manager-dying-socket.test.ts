import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'

// A message written while the socket is already dead on the server side but
// still OPEN here (the server closed it after missed pings; this side has not
// read the close yet) leaves this host and never reaches the server. Without
// a receipt nothing sent it again, and the reattach snapshot, which does not
// list it, turned it into "no longer tracked after a restart" for good.

const managers: ConnectionManager[] = []
afterEach(() => { managers.splice(0).forEach(m => m.dispose()); vi.useRealTimers() })

function fixture() {
  vi.useFakeTimers()
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as any,
    { webContents: { send: publish } } as any, 'tab')
  managers.push(manager)
  const internal = manager as any
  const socket = () => {
    const frames: any[] = []
    return { frames, readyState: 1, send: (frame: string) => frames.push(JSON.parse(frame)), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() }
  }
  const first = socket()
  internal.session.link.adopt(first)
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'live' })
  internal.session.identity.conversationId = 'conv-1'
  internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'live', id: '', known: [], receiptWindow: 'before' })
  const rows = () => publish.mock.calls.filter(c => c[0] === 'session:submission').map(c => c[2])
  // The socket is gone: its frames went nowhere, the tab reconnects.
  const drop = () => { internal.session.link.adopt(null); internal.session.connection.state = { status: 'connecting' } }
  const back = (sessionId: string) => {
    const next = socket()
    internal.session.link.adopt(next)
    internal.session.dispatchMessage({ type: 'session:created', sessionId, ...(sessionId === 'live' ? { reattached: true } : {}) })
    return next
  }
  const submits = (s: { frames: any[] }) => s.frames.filter(f => f.type === 'session:submitText')
  return { manager, internal, first, rows, drop, back, submits }
}

it('sends a message the dead socket swallowed again, under its id, when the same session is back', () => {
  const f = fixture()
  f.manager.submitText('swallowed', 'lost')
  expect(f.submits(f.first)).toHaveLength(1)
  f.drop()
  const next = f.back('live')
  expect(f.submits(next)).toEqual([])
  f.internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'live', id: '', known: [], receiptWindow: 'before' })
  expect(f.submits(next)).toEqual([{ type: 'session:submitText', data: 'swallowed', submissionId: 'lost' }])
  expect(f.rows().at(-1).known).toContain('lost')
  // Once only.
  f.drop()
  f.internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'live', id: 'lost', state: 'read' })
  expect(f.submits(f.back('live'))).toEqual([])
})

it.each(['rotated', 'absent', 'tracked', 'journal', 'different chat'])('does not replay on %s', mode => {
  const f = fixture()
  f.manager.submitText('swallowed', 'lost', undefined, mode === 'journal')
  f.drop()
  const next = f.back('live')
  if (mode === 'different chat') f.internal.session.identity.conversationId = 'conv-2'
  f.internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'live', id: '',
    known: mode === 'tracked' ? ['lost'] : [], receiptWindow: mode === 'absent' ? undefined : mode === 'rotated' ? 'after' : 'before' })
  expect(f.submits(next)).toEqual([])
})

it('does not send again what the server already confirmed', () => {
  const f = fixture()
  f.manager.submitText('confirmed', 'ok')
  f.internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'live', id: 'ok', text: 'confirmed', state: 'queued' })
  f.drop()
  expect(f.submits(f.back('live'))).toEqual([])
})

it('asks the user to check and retry when another session answers: it may have run in the old one', () => {
  const f = fixture()
  f.manager.submitText('maybe ran', 'unsure')
  f.drop()
  const next = f.back('restarted')
  expect(f.submits(next)).toEqual([])
  expect(f.rows().at(-1)).toMatchObject({ id: 'unsure', text: 'maybe ran', state: 'uncertain', retryable: true })
  f.manager.submissionAction('unsure', 'push')
  expect(f.submits(next)).toEqual([{ type: 'session:submitText', data: 'maybe ran', submissionId: 'unsure' }])
})

it('keeps a message that waited behind a turn a server restart cut, and sends it only on the word of the user', () => {
  const f = fixture()
  f.manager.submitText('waited', 'behind')
  f.internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'live', id: 'behind', text: 'waited', state: 'queued' })
  f.drop()
  const next = f.back('restarted')
  f.internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'restarted', id: '', known: [] })
  expect(f.submits(next)).toEqual([])
  expect(f.rows().filter(row => row.id === 'behind').at(-1)).toMatchObject({ text: 'waited', state: 'uncertain', retryable: true, actions: ['push', 'cancel'] })
  f.manager.submissionAction('behind', 'push')
  expect(f.submits(next)).toEqual([{ type: 'session:submitText', data: 'waited', submissionId: 'behind' }])
})
