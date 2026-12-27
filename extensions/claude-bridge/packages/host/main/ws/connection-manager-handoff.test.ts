import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'
import { ipcMain } from '@kaminide/host-compat'

const managers: ConnectionManager[] = []

it('a manual retry replaces the pending timer even when no socket was created', () => {
  vi.useFakeTimers()
  const manager = new ConnectionManager({ serverUrl: 'invalid:', token: 'synthetic' } as any,
    { webContents: { send: vi.fn() } } as any, 'tab')
  managers.push(manager)
  manager.connect()
  expect(manager.getState()).toMatchObject({ status: 'connecting', retryAttempt: 1 })
  const firstRetry = manager.getState().nextRetryAt!
  const states = vi.spyOn((manager as any).session, 'setState')
  vi.advanceTimersByTime(100)
  manager.reconnect()
  expect(states.mock.calls[0]?.[0]).toMatchObject({ status: 'connecting', transportFailure: 'address' })
  expect(manager.getState()).toMatchObject({ status: 'connecting', retryAttempt: 2 })
  vi.advanceTimersByTime(firstRetry - Date.now())
  expect(manager.getState().retryAttempt).toBe(2)
})

it('forwards Dismiss to the server receipt owner', () => {
  const f = fixture()
  f.manager.submitText('old message', 'old')
  f.receipt('old', 'uncertain')
  f.frames.length = 0
  f.manager.submissionAction('old', 'dismiss')
  expect(f.frames).toEqual([{ type: 'session:submission-action', id: 'old', action: 'dismiss' }])
})
afterEach(() => { managers.splice(0).forEach(m => m.dispose()); vi.useRealTimers(); vi.restoreAllMocks() })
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
  const receipt = (id: string, state: string) => internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'old', id, state })
  const rows = () => publish.mock.calls.filter(c => c[0] === 'session:submission').map(c => c[2])
  return { manager, internal, socket, publish, frames, receipt, rows }
}

it('settles a client-owned Unconfirmed ID after replacement when the new server has no receipt', () => {
  const f = fixture()
  f.manager.submitText('only this client remembers', 'client-only')
  f.receipt('client-only', 'native')
  f.manager.disconnectForRebind()
  f.internal.session.dispatchMessage({ type: 'session:handoff', sessionId: 'old', transferable: [] })
  f.internal.session.link.adopt(f.socket)
  f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 'replacement' })
  f.frames.length = 0
  f.manager.submissionAction('client-only', 'dismiss')
  expect(f.frames).toEqual([{ type: 'session:submission-action', id: 'client-only', action: 'dismiss' }])
  f.internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'replacement', id: 'client-only', state: 'cancelled', committed: true, receiptMissing: true })
  expect(f.rows().at(-1)).toMatchObject({ id: 'client-only', state: 'cancelled', committed: true, receiptMissing: true })
  f.publish.mockClear()
  f.internal.session.core.desk.handoff.replay()
  expect(f.rows()).toEqual([])
})

it('publishes a help snapshot with its original engine and catalog after an engine switch', async () => {
  const f = fixture()
  const read = vi.spyOn(ipcMain, 'invokeHandler').mockResolvedValue([{ name: 'original-project-command' }])
  const receipt = { type: 'session:submission', sessionId: 'old', id: 'help', text: '/help', state: 'read', localResponseKind: 'session-help', localResponseEngine: 'claude' }
  f.internal.session.dispatchMessage(receipt)
  await vi.waitFor(() => expect(f.rows()).toHaveLength(1))
  const original = f.rows()[0]
  expect(original.localResponseTitle).toBe('Claude · Session help')
  expect(original.localResponse).toContain('/original-project-command')
  expect(read).toHaveBeenCalledWith('skills:list', expect.anything(), 'tab')
  f.internal.session.engine.engine = 'codex'
  read.mockResolvedValue([{ name: 'changed-project-command' }])
  f.internal.session.dispatchMessage(receipt)
  await vi.waitFor(() => expect(f.rows()).toHaveLength(2))
  expect(f.rows()[1]).toEqual(original)
  expect(read).toHaveBeenCalledOnce()
})

it('moves Sending/Queued to the replacement session once with their original IDs', () => {
  const f = fixture()
  f.manager.submitText('first', 'one'); f.receipt('one', 'sending')
  f.manager.submitText('second', 'two'); f.receipt('two', 'queued')
  f.manager.disconnectForRebind()
  expect(f.frames.at(-1)).toEqual({ type: 'session:end', handoff: true })
  expect(f.socket.close).not.toHaveBeenCalled()
  f.internal.session.dispatchMessage({ type: 'session:handoff', sessionId: 'unrelated', transferable: ['one'] })
  expect(f.socket.close).not.toHaveBeenCalled()
  f.internal.session.dispatchMessage({ type: 'session:handoff', sessionId: 'old', transferable: ['one', 'two'] })
  expect(f.socket.close).toHaveBeenCalledOnce()
  f.internal.session.link.adopt(f.socket)
  f.frames.length = 0
  f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 'new' })
  f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 'new' })
  expect(f.frames).toEqual([
    { type: 'session:workspace-permission', sessionId: 'new', mode: 'bypassPermissions' },
    { type: 'session:submitText', data: 'first', submissionId: 'one' },
    { type: 'session:submitText', data: 'second', submissionId: 'two' },
    { type: 'session:workspace-permission', sessionId: 'new', mode: 'bypassPermissions' },
  ])
  f.internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'new', id: '', known: [] })
  expect(f.rows().at(-1).known).toEqual(['one', 'two'])
  // Late receipts from the retired socket cannot settle the replacement's sends.
  const before = f.rows().length
  f.receipt('one', 'read')
  f.receipt('two', 'native')
  expect(f.rows()).toHaveLength(before)
  for (const [id, state] of [['one', 'read'], ['two', 'native']])
    f.internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'new', id, state })
  expect(f.rows().slice(-2)).toMatchObject([{ id: 'one', state: 'read' }, { id: 'two', state: 'native' }])
})

it('retains unconfirmed native delivery with a visible reason and working retry/cancel', () => {
  const f = fixture()
  for (const id of ['retry', 'cancel']) { f.manager.submitText(id, id); f.receipt(id, 'native') }
  f.manager.disconnectForRebind()
  f.internal.session.dispatchMessage({ type: 'session:handoff', sessionId: 'old', transferable: [] })
  expect(f.rows().at(-1)).toMatchObject({ state: 'uncertain', retryable: true, cancelable: true, warning: expect.stringContaining('previous CLI') })
  f.manager.submissionAction('retry', 'push')
  expect(f.rows().at(-1).warning).toContain('Reconnect')
  f.internal.session.link.adopt(f.socket)
  f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 'new' })
  f.frames.length = 0
  f.manager.submissionAction('retry', 'push')
  f.manager.submissionAction('retry', 'push')
  f.internal.session.dispatchMessage({ type: 'session:submission', sessionId: 'new', id: '', known: [] })
  expect(f.rows().at(-1).known).toContain('retry')
  f.manager.submissionAction('cancel', 'cancel')
  expect(f.frames.filter(m => m.type === 'session:submitText')).toEqual([{ type: 'session:submitText', data: 'retry', submissionId: 'retry' }])
  expect(f.rows().at(-1)).toMatchObject({ id: 'cancel', state: 'cancelled' })
})

it('waits for the server handoff outcome before reconnecting even when hooks take longer than two seconds', () => {
  const f = fixture()
  f.manager.submitText('unknown', 'lost')
  f.manager.disconnectForRebind()
  f.manager.connect()
  const connect = vi.spyOn(f.internal.session.core, 'connect').mockImplementation(() => {})
  vi.advanceTimersByTime(60_000)
  expect(connect).not.toHaveBeenCalled()
  expect(f.socket.close).not.toHaveBeenCalled()
  f.internal.session.dispatchMessage({ type: 'session:handoff', sessionId: 'old', transferable: ['lost'] })
  expect(connect).toHaveBeenCalledOnce()
})

it('reconnect() hands off queued submissions on an open socket and re-delivers them in order', () => {
  const f = fixture()
  f.manager.submitText('first queued', 'q1')
  f.manager.submitText('second queued', 'q2')
  f.receipt('q1', 'queued')
  f.receipt('q2', 'queued')

  const connect = vi.spyOn(f.internal.session.core, 'connect').mockImplementation(() => {})
  f.manager.reconnect()
  expect(f.frames.at(-1)).toEqual({ type: 'session:end', handoff: true })
  expect(connect).not.toHaveBeenCalled()

  f.internal.session.dispatchMessage({ type: 'session:handoff', sessionId: 'old', transferable: ['q1', 'q2'] })
  expect(connect).toHaveBeenCalledOnce()

  f.internal.session.link.adopt(f.socket)
  f.frames.length = 0
  f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 'new' })
  expect(f.frames).toEqual([
    { type: 'session:workspace-permission', sessionId: 'new', mode: 'bypassPermissions' },
    { type: 'session:submitText', data: 'first queued', submissionId: 'q1' },
    { type: 'session:submitText', data: 'second queued', submissionId: 'q2' },
  ])
})

it('reconnect() connects directly when the socket is already closed', () => {
  const f = fixture()
  f.internal.session.link.adopt(null)
  const connect = vi.spyOn(f.internal.session.core, 'connect').mockImplementation(() => {})
  f.manager.reconnect()
  expect(connect).toHaveBeenCalledOnce()
})

it('keeps configuration refusal visible on the open transport without an establish or reconnect loop', async () => {
  const f = fixture()
  const connect = vi.spyOn(f.internal.session.core, 'connect').mockImplementation(() => {})
  f.internal.session.link.armEstablish()
  f.internal.session.dispatchMessage({ type: 'session:error', fatal: false, configurationRejected: true, error: 'Unsupported HTTP hook' })
  expect(f.manager.getState()).toMatchObject({ status: 'error', error: 'Unsupported HTTP hook' })
  await vi.advanceTimersByTimeAsync(120_000)
  expect(f.socket.close).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
  expect(f.manager.getState()).toMatchObject({ status: 'error', error: 'Unsupported HTTP hook' })
})

it('retries by itself when the refusal is its own failed snapshot upload, and keeps backing off', async () => {
  const f = fixture()
  const connect = vi.spyOn(f.internal.session.core, 'connect').mockImplementation(() => {})
  f.internal.session.start.hooks.failed = true
  f.internal.session.dispatchMessage({ type: 'session:error', fatal: false, configurationRejected: true, error: 'Configuration snapshot synchronization failed; retry synchronization' })
  expect(f.manager.getState()).toMatchObject({ status: 'connecting', retryAttempt: 1 })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(connect).toHaveBeenCalledOnce()
  f.internal.session.dispatchMessage({ type: 'session:error', fatal: false, configurationRejected: true, error: 'Configuration snapshot synchronization failed; retry synchronization' })
  expect(f.manager.getState()).toMatchObject({ status: 'connecting', retryAttempt: 2 })
})

it.each(['session:closed', 'session:handoff'])('ends once after %s, even with a reconnect requested while waiting', type => {
  const f = fixture()
  const connect = vi.spyOn(f.internal.session.core, 'connect').mockImplementation(() => {})
  f.manager.disconnectForRebind()
  f.manager.reconnect()
  f.internal.session.dispatchMessage({ type, sessionId: 'old', transferable: [] })
  expect(f.frames.filter(frame => frame.type === 'session:end')).toEqual([{ type: 'session:end', handoff: true }])
  expect(f.socket.close).toHaveBeenCalledOnce()
  expect(connect).toHaveBeenCalledOnce()
})
