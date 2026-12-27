import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'
import { MAX_REFUSAL_RESTORES } from '@kamin/bridge-client/host'

// A refused message must come back to a composer with its attachments even when
// the view that sent it is gone (reloaded) by the time the refusal arrives. The
// tab keeps each refused draft until a composer claims it, exactly once.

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
  const drop = () => { internal.session.link.adopt({ ...socket, readyState: 3 }); internal.session.connection.state.status = 'connecting' }
  return { manager, internal, drop }
}
const file = (path: string) => ({ path, name: path.split('/').pop()!, ext: 'png' })
const draft = (text: string, ...paths: string[]) => ({ text, attachments: paths.map(file) })

it.each(['offline', 'handoff'])('Cancel returns an unsent %s draft once', where => {
  const f = fixture()
  const original = draft('look here', '/work/file.png')
  if (where === 'offline') f.drop()
  f.manager.submitText('with context', 'pending', original)
  if (where === 'handoff') {
    f.manager.disconnectForRebind()
    f.internal.session.dispatchMessage({ type: 'session:handoff', sessionId: 'old', transferable: ['pending'] })
  }
  f.manager.submissionAction('pending', 'cancel')
  expect(f.manager.claimRestores()).toEqual([{ id: 'pending', draft: original, unrestored: [] }])
  expect(f.manager.claimRestores()).toEqual([])
})

it('keeps a draft refused by the tab itself until a composer claims it, once', () => {
  const f = fixture()
  f.drop()
  f.manager.submitText('held text', 'held', draft('held text', '/w/a.png'))
  vi.advanceTimersByTime(5 * 60_000)
  f.manager.submitText('escaped', 'escaped', draft('escaped', '/w/b.png'))
  f.manager.escapeSession()
  f.internal.session.identity.hold = { pendingId: null }
  f.manager.submitText('plain', 'plain')
  expect(f.manager.claimRestores()).toEqual([
    { id: 'held', draft: draft('held text', '/w/a.png'), unrestored: [] },
    { id: 'escaped', draft: draft('escaped', '/w/b.png'), unrestored: [] },
    { id: 'plain', draft: draft('plain'), unrestored: [] },
  ])
  expect(f.manager.claimRestores()).toEqual([])
})

it('keeps a draft the server refused, with the attachments the tab sent it with', () => {
  const f = fixture()
  f.manager.submitText('with context', 'a', draft('typed', '/w/a.png'))
  f.manager.submitText('server knows', 'b', draft('typed b'))
  f.manager.submitText('text only', 'c')
  f.manager.submitText('read', 'd', draft('read', '/w/d.png'))
  f.internal.session.dispatchMessage({ type: 'session:submission', id: 'a', state: 'cancelled', rejected: true, text: 'with context' })
  f.internal.session.dispatchMessage({ type: 'session:submission', id: 'b', state: 'cancelled', rejected: true, text: 'server knows', restore: draft('from server', '/w/s.png') })
  f.internal.session.dispatchMessage({ type: 'session:submission', id: 'c', state: 'cancelled', rejected: true, text: 'text only' })
  f.internal.session.dispatchMessage({ type: 'session:submission', id: 'd', state: 'read', text: 'read' })
  // A replayed refusal is history: it was kept (or claimed) when it happened.
  f.internal.session.dispatchMessage({ type: 'session:submission', id: 'e', state: 'cancelled', rejected: true, snapshot: true, text: 'old' })
  expect(f.manager.claimRestores(['c', 'a'])).toEqual([
    { id: 'a', draft: draft('typed', '/w/a.png'), unrestored: [] },
    { id: 'c', draft: draft('text only'), unrestored: [] },
  ])
  expect(f.manager.claimRestores()).toEqual([{ id: 'b', draft: draft('from server', '/w/s.png'), unrestored: [] }])
})

it('keeps a refusal its input could not take until a view puts it back', () => {
  const f = fixture()
  f.manager.keepRestore('big', draft('refused text', '/w/a.png'))
  expect(f.manager.claimRestores(['big'])).toEqual([{ id: 'big', draft: draft('refused text', '/w/a.png'), unrestored: [] }])
  expect(f.manager.claimRestores(['big'])).toEqual([])
})

it('keeps a bounded number of unclaimed drafts, dropping the oldest', () => {
  const f = fixture()
  f.internal.session.identity.hold = { pendingId: null }
  for (let i = 0; i <= MAX_REFUSAL_RESTORES; i++) f.manager.submitText(`m${i}`, `m${i}`)
  const kept = f.manager.claimRestores()
  expect(kept).toHaveLength(MAX_REFUSAL_RESTORES)
  expect(kept[0].id).toBe('m1')
})
