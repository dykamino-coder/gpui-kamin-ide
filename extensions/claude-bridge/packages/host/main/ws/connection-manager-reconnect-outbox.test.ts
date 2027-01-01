import { afterEach, expect, it, vi } from 'vitest'
import type { SubmissionDraft } from '@kamin/bridge-submissions'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'
import { CHANGED_WARNING, HOLD_WARNING } from '@kamin/bridge-client/host'

// A message written while the chat's own conversation reconnects (Bridge server
// restart): it waits visibly and goes out once that conversation is back,
// instead of being refused and having to be sent again by hand.

const managers: ConnectionManager[] = []
afterEach(() => { managers.splice(0).forEach(m => m.dispose()); vi.useRealTimers() })
function fixture() {
  vi.useFakeTimers()
  const publish = vi.fn(), frames: any[] = []
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as any,
    { webContents: { send: publish } } as any, 'tab')
  managers.push(manager)
  const internal = manager as any
  const socket = { readyState: 1, send: (frame: string) => frames.push(JSON.parse(frame)), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() }
  internal.session.link.adopt(socket)
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'old' })
  internal.session.identity.conversationId = 'conv-1'
  const rows = () => publish.mock.calls.filter(c => c[0] === 'session:submission').map(c => c[2])
  const sent = () => frames.filter(m => m.type === 'session:submitText')
  // Server gone: the socket closed and the tab is reconnecting.
  const drop = () => { internal.session.link.adopt({ ...socket, readyState: 3 }); internal.session.connection.state.status = 'connecting' }
  const back = () => { internal.session.link.adopt(socket); internal.session.dispatchMessage({ type: 'session:created', sessionId: 'new' }) }
  // The server's receipt: a later reattach has nothing left to send again.
  const confirm = (...ids: string[]) =>
    ids.forEach(id => internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'new', id, state: 'queued' }))
  return { manager, internal, rows, sent, frames, drop, back, confirm }
}

it('holds messages written during the reconnect, shows it, and sends them in order once the chat is back', () => {
  const f = fixture()
  f.drop()
  f.manager.submitText('first', 'one')
  f.manager.submitText('second', 'two')
  expect(f.rows()).toEqual([
    expect.objectContaining({ id: 'one', state: 'queued', cancelable: true, warning: HOLD_WARNING }),
    expect.objectContaining({ id: 'two', state: 'queued', warning: HOLD_WARNING }),
  ])
  expect(f.rows().some(r => r.rejected)).toBe(false)
  expect(f.sent()).toEqual([])
  vi.advanceTimersByTime(5_000)
  f.back()
  expect(f.sent()).toEqual([
    { type: 'session:submitText', data: 'first', submissionId: 'one' },
    { type: 'session:submitText', data: 'second', submissionId: 'two' },
  ])
  // Once only: a later reconnect does not send them again.
  f.confirm('one', 'two')
  f.back()
  expect(f.sent()).toHaveLength(2)
})

it('a held message the reattach snapshot does not list yet stays tracked', () => {
  const f = fixture()
  f.drop()
  f.manager.submitText('held', 'h')
  f.back()
  // The server lists its receipts before it reads the frame sent after session:created.
  f.internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'new', id: '', known: [] })
  expect(f.rows().at(-1).known).toContain('h')
})

it.each([false, true])('preserves the Bridge original with attachments, reconnect=%s', reconnect => {
  const f = fixture()
  const original = { text: 'original\n────\n(current)', attachments: [{ name: 'image.png', path: '/workspace/image.png', ext: 'png' }] } satisfies SubmissionDraft
  if (reconnect) f.drop()
  f.manager.submitText('original with injected context', 'source', original)
  if (reconnect) f.back()
  expect(f.sent()).toEqual([{ type: 'session:submitText', data: 'original with injected context', submissionId: 'source', submissionContext: { original } }])
  f.confirm('source')
  f.back()
  expect(f.sent()).toHaveLength(1)
})

it('keeps a held message however long the chat takes to come back, and sends it once', () => {
  const f = fixture()
  f.drop()
  f.manager.submitText('late', 'late')
  vi.advanceTimersByTime(10 * 60_000)
  expect(f.rows().some(r => r.rejected)).toBe(false)
  expect(f.rows().at(-1)).toMatchObject({ id: 'late', state: 'queued', warning: HOLD_WARNING })
  f.back()
  expect(f.sent()).toEqual([{ type: 'session:submitText', data: 'late', submissionId: 'late' }])
  f.confirm('late')
  f.back()
  expect(f.sent()).toHaveLength(1)
})

it('preserves urgent steering with its submission ID across reconnect, once', () => {
  const f = fixture()
  f.drop()
  f.manager.submitText('urgent correction', 'urgent')
  f.manager.submissionAction('urgent', 'steer')
  f.back()
  expect(f.sent()).toEqual([{ type: 'session:submitText', data: 'urgent correction', submissionId: 'urgent' }])
  const actions = () => f.frames.filter(frame => frame.type === 'session:submission-action')
  expect(actions()).toEqual([{ type: 'session:submission-action', id: 'urgent', action: 'steer' }])
  f.back()
  expect(actions()).toHaveLength(1)
})

it('never delivers into another conversation: the text goes back to the composer', () => {
  const f = fixture()
  f.drop()
  f.manager.submitText('for conv-1', 'c1')
  f.internal.session.identity.conversationId = 'conv-2'
  f.back()
  expect(f.sent()).toEqual([])
  expect(f.rows().at(-1)).toMatchObject({ id: 'c1', rejected: true, warning: CHANGED_WARNING })
})

it('a held message can be cancelled; Send now waits for the chat like the hold itself', () => {
  const f = fixture()
  f.drop()
  f.manager.submitText('drop me', 'x')
  f.manager.submitText('keep me', 'y')
  f.manager.submissionAction('y', 'push')
  f.manager.submissionAction('x', 'cancel')
  expect(f.rows().at(-1)).toMatchObject({ id: 'x', state: 'cancelled' })
  f.back()
  expect(f.sent()).toEqual([{ type: 'session:submitText', data: 'keep me', submissionId: 'y' }])
})

it('Escape returns what waits for the reconnect, once, and asks the server for the rest', () => {
  const f = fixture()
  f.drop()
  f.manager.submitText('first held', 'h1')
  f.manager.submitText('second held', 'h2')
  f.manager.escapeSession()
  const returned = f.rows().filter(r => r.rejected)
  expect(returned.map(r => [r.id, r.text])).toEqual([['h1', 'first held'], ['h2', 'second held']])
  f.manager.escapeSession()
  expect(f.rows().filter(r => r.rejected)).toHaveLength(2)
  f.back()
  expect(f.sent()).toEqual([])
  f.manager.escapeSession()
  expect(f.frames.filter(m => m.type === 'session:interrupt').at(-1)).toEqual({ type: 'session:interrupt', stopId: expect.any(String), returnQueue: true })
})

it('still refuses during identity recovery, a chosen new conversation or a parked resume', () => {
  for (const setup of [
    (i: any) => { i.hold = { pendingId: null } },
    (i: any) => { i.pendingNewConversation = true },
    (i: any) => { i.parked = true },
    (i: any) => { i.conversationId = null },
  ]) {
    const f = fixture()
    f.drop()
    setup(f.internal.session.identity)
    f.manager.submitText('not held', 'n')
    expect(f.rows().at(-1)).toMatchObject({ id: 'n', rejected: true })
    f.internal.session.identity.hold = null
    f.internal.session.identity.pendingNewConversation = false
    f.internal.session.identity.parked = false
    f.back()
    expect(f.sent()).toEqual([])
  }
})
