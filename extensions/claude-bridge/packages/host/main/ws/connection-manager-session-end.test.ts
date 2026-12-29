import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('../plugin-monitors', () => ({ handleMonitorTriggerCommand: vi.fn(async () => false) }))
const executeHook = vi.fn(async () => ({ stdout: 'ok', stderr: '', exitCode: 0, outcome: 'success', durationMs: 3 }))
vi.mock('../hooks/executor', () => ({ executeHook }))
import { UPDATE_CLOSE_CODE } from '@kamin/bridge-client/protocol'
import { ConnectionManager } from './kaminide-tab'
import { closeSessionEndTransports, sessionEnds } from '@kamin/bridge-client/host'

// BR-18A: on a tab close the client sent `session:end` and closed its socket in
// the same tick, so the server's relay of the session's own local SessionEnd
// hook found no client and the hook never ran.

const managers: ConnectionManager[] = []
afterEach(() => { managers.splice(0).forEach(m => m.dispose()); closeSessionEndTransports(); vi.useRealTimers(); executeHook.mockClear() })

class FakeSocket extends EventEmitter {
  readyState = 1
  sent: any[] = []
  send = vi.fn((frame: string) => { this.sent.push(JSON.parse(frame)) })
  close = vi.fn((_code?: number) => { this.readyState = 3; this.emit('close', 1000, Buffer.from('')) })
}

function fixture(protocol: 1 | null = 1) {
  vi.useFakeTimers()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic', cwd: '' } as any,
    { isDestroyed: () => false, webContents: { send: vi.fn() } } as any, 'tab')
  managers.push(manager)
  const socket = new FakeSocket()
  const internal = manager as any
  internal.session.link.adopt(socket)
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'pty-1', sessionEndProtocol: protocol })
  return { manager, socket }
}

const relayed = { type: 'hook:execute', requestId: 'r1', sessionId: 'pty-1', event: 'SessionEnd', command: 'marker', payload: {}, timeoutMs: 1000 }

it.each([false, true])('releases a closed tab before the final hook, pending handoff %s', async handoff => {
  const { manager, socket } = fixture()
  const internal = manager as any
  const unsubscribe = vi.spyOn(internal.session.commands, 'offShells')
  const rows = [{ type: 'assistant', uuid: 'answer', message: { content: 'x'.repeat(400_000) } }]
  internal.session.dispatchMessage({ type: 'jsonl:entries', entries: rows, replay: true })
  internal.session.history.cachedSubagentEntries.push('a', 'worker', 'a', rows)
  internal.session.history.streams.set({ __streaming: true, message: { id: 'writing' } }, true)
  internal.session.core.desk.outbox.hold({ id: 'held', text: 'draft', conversationId: 'old' })
  expect(manager.getChatEntries()).toEqual(rows)
  if (handoff) manager.reconnect()
  const mirror = { append: vi.fn(), close: vi.fn() }
  internal.session.history.mirror = mirror
  internal.session.history.mirrorHead = 'file'
  manager.dispose({ endSession: true })
  manager.dispose()
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(manager.getChatEntries()).toEqual([])
  expect(internal.session.history.cachedJsonlEntries).toHaveLength(0)
  expect(internal.session.history.cachedSubagentEntries.size).toBe(0)
  expect(internal.session.history.streams.snapshot()).toEqual([])
  expect(internal.session.core.desk.outbox.has('held')).toBe(false)
  expect(socket.sent.filter(m => m.type === 'session:end')).toEqual([handoff
    ? { type: 'session:end', handoff: true } : { type: 'session:end' }])
  expect(socket.close).not.toHaveBeenCalled()
  socket.emit('message', Buffer.from(JSON.stringify(relayed)))
  await vi.advanceTimersByTimeAsync(0)
  expect(socket.sent.at(-1)).toMatchObject({ type: 'hook:response', requestId: 'r1' })
  socket.emit('message', Buffer.from(JSON.stringify({ type: 'jsonl:entries', entries: [{ uuid: 'late' }] })))
  expect(mirror.append).toHaveBeenCalledWith([{ uuid: 'late' }], 'file')
  expect(mirror.close).not.toHaveBeenCalled()
  socket.emit('message', Buffer.from(JSON.stringify({ type: handoff ? 'session:handoff' : 'session:closed', sessionId: 'pty-1' })))
  expect(socket.close).toHaveBeenCalledOnce()
  expect(mirror.close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not wait for an acknowledgement unsupported by an older server', () => {
  const { manager, socket } = fixture()
  ;(manager as any).session.dispatchMessage({ type: 'session:created', sessionId: 'pty-1' })
  manager.disconnect({ endSession: true })
  expect(socket.close).toHaveBeenCalledOnce()
})

it('accepts the empty-session receipt when rebind races with session creation', () => {
  const { manager, socket } = fixture()
  manager.disconnectForRebind()
  ;(manager as any).session.dispatchMessage({ type: 'session:closed', sessionId: '', outcome: 'success' })
  expect(socket.close).toHaveBeenCalledOnce()
  expect((manager as any).session.core.handoffWait).toBeUndefined()
})

it.each([
  ['a modern server that will finish the session', 1, true, false],
  ['an older server', null, true, true],
  ['a fatal error without a promised receipt', 1, false, true],
] as const)('fatal session:error from %s', async (_name, protocol, awaitClosed, closesAtOnce) => {
  const { manager, socket } = fixture(protocol)
  ;(manager as any).session.dispatchMessage({ type: 'session:error', error: 'refused', ...(awaitClosed ? { awaitClosed } : {}) })
  expect(socket.close).toHaveBeenCalledTimes(closesAtOnce ? 1 : 0)
  if (closesAtOnce) return
  // The SessionEnd relayed while the server stops the CLI still runs here.
  socket.emit('message', Buffer.from(JSON.stringify(relayed)))
  await vi.advanceTimersByTimeAsync(0)
  expect(executeHook).toHaveBeenCalledOnce()
  expect(socket.sent.at(-1)).toMatchObject({ type: 'hook:response', requestId: 'r1' })
  socket.emit('message', Buffer.from(JSON.stringify({ type: 'session:closed', sessionId: 'pty-1', outcome: 'success' })))
  expect(socket.close).toHaveBeenCalledOnce()
})

it('runs the SessionEnd hook relayed after session:end and answers on the same socket', async () => {
  const { manager, socket } = fixture()
  manager.disconnect({ endSession: true })
  expect(socket.sent.at(-1)).toEqual({ type: 'session:end' })
  expect(socket.close).not.toHaveBeenCalled()

  socket.emit('message', Buffer.from(JSON.stringify(relayed)))
  await vi.advanceTimersByTimeAsync(0)
  expect(executeHook).toHaveBeenCalledOnce()
  expect(socket.sent.at(-1)).toMatchObject({ type: 'hook:response', requestId: 'r1', result: { outcome: 'success' } })
})

it('waits for server completion even after a slow hook has replied', async () => {
  const { manager, socket } = fixture()
  let finish!: () => void
  executeHook.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 1 })
  }))
  manager.disconnect({ endSession: true })
  socket.emit('message', Buffer.from(JSON.stringify(relayed)))
  await vi.advanceTimersByTimeAsync(60000)
  expect(socket.close).not.toHaveBeenCalled()
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(socket.sent.at(-1)).toMatchObject({ type: 'hook:response', requestId: 'r1' })
  expect(socket.close).not.toHaveBeenCalled()
  socket.emit('message', Buffer.from(JSON.stringify({ type: 'session:closed', sessionId: 'pty-1', outcome: 'success' })))
  expect(socket.close).toHaveBeenCalledOnce()
})

it('closes immediately on the server receipt when there are no handlers', async () => {
  const { manager, socket } = fixture()
  manager.disconnect({ endSession: true })
  await vi.advanceTimersByTimeAsync(60000)
  expect(socket.close).not.toHaveBeenCalled()
  socket.emit('message', Buffer.from(JSON.stringify({ type: 'session:closed', sessionId: 'pty-1', outcome: 'success' })))
  expect(socket.close).toHaveBeenCalledOnce()
})

it('closes at once on a disconnect that does not end the session', () => {
  const { manager, socket } = fixture()
  manager.disconnect()
  expect(socket.close).toHaveBeenCalledOnce()
  expect(socket.sent.some(m => m.type === 'session:end')).toBe(false)
})

it('closes ended sockets at once when the host shuts down, and only once', async () => {
  const { manager, socket } = fixture()
  manager.disconnect({ endSession: true })
  expect(socket.close).not.toHaveBeenCalled()
  closeSessionEndTransports()
  expect(socket.close).toHaveBeenCalledOnce()
  closeSessionEndTransports()
  await vi.advanceTimersByTimeAsync(60000)
  expect(socket.close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it.each([true, false])('keeps the final relay for a requested handoff, supported = %s', supported => {
  const { manager, socket } = fixture()
  const recover = vi.fn()
  manager.tabHooks.closingQueue = (tab, session) => {
    expect([tab, session]).toEqual(['tab', 'pty-1'])
    return recover
  }
  manager.dispose({ endSession: true })
  expect(socket.sent.at(-1)).toEqual({ type: 'session:end', handoff: true })
  const receive = (msg: object) => socket.emit('message', Buffer.from(JSON.stringify(msg)))
  vi.advanceTimersByTime(60_000)
  expect(socket.close).not.toHaveBeenCalled()
  receive({ type: 'session:closed', sessionId: 'pty-1', outcome: 'success' })
  receive({ type: 'session:handoff', sessionId: 'foreign', transferable: ['wrong'] })
  expect(socket.close).not.toHaveBeenCalled()
  expect(recover).not.toHaveBeenCalled()
  if (supported) {
    receive({ type: 'session:handoff', sessionId: 'pty-1', transferable: ['held'] })
    expect(recover).toHaveBeenCalledWith(['held'])
  } else {
    vi.advanceTimersByTime(5000)
    expect(recover).toHaveBeenCalledWith([])
  }
  expect(socket.close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('an app that closes ends its chat, runs the last hook and waits for the server only so long', async () => {
  const { manager, socket } = fixture()
  manager.dispose({ leaving: 'closed' })
  expect(socket.sent.filter(m => m.type === 'session:end')).toEqual([{ type: 'session:end', leaving: true }])
  const done = vi.fn()
  void sessionEnds(2000).then(done)
  socket.emit('message', Buffer.from(JSON.stringify(relayed)))
  await vi.advanceTimersByTimeAsync(1000)
  expect(socket.sent.at(-1)).toMatchObject({ type: 'hook:response', requestId: 'r1' })
  expect(done).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1000)
  expect(done).toHaveBeenCalledOnce()
  expect(socket.close).toHaveBeenCalledOnce()
})

it('the wait of an app that closes ends with the last confirmation', async () => {
  const first = fixture(), second = fixture()
  for (const { manager } of [first, second]) manager.dispose({ leaving: 'closed' })
  const done = vi.fn()
  void sessionEnds(2000).then(done)
  const closed = Buffer.from(JSON.stringify({ type: 'session:closed', sessionId: 'pty-1', outcome: 'success' }))
  first.socket.emit('message', closed)
  await vi.advanceTimersByTimeAsync(0)
  expect(done).not.toHaveBeenCalled()
  second.socket.emit('message', closed)
  await vi.advanceTimersByTimeAsync(0)
  expect(done).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it.each([['update', [UPDATE_CLOSE_CODE]], [undefined, [undefined]]] as const)('an app that ends for %s keeps its session', async (leaving, code) => {
  const { manager, socket } = fixture()
  manager.dispose({ leaving })
  expect(socket.sent.some(m => m.type === 'session:end')).toBe(false)
  expect(socket.close.mock.calls).toEqual([code])
  await sessionEnds(2000)
})
