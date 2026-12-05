import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('../plugin-monitors', () => ({ handleMonitorTriggerCommand: vi.fn(async () => false) }))
const executeHook = vi.fn(async () => ({ stdout: 'ok', stderr: '', exitCode: 0, outcome: 'success', durationMs: 3 }))
vi.mock('../hooks/executor', () => ({ executeHook }))
import { ConnectionManager } from './connection-manager'
import { closeSessionEndTransports } from './session-close'

// BR-18A: on a tab close the client sent `session:end` and closed its socket in
// the same tick, so the server's relay of the session's own local SessionEnd
// hook found no client and the hook never ran.

const managers: ConnectionManager[] = []
afterEach(() => { managers.splice(0).forEach(m => m.dispose()); closeSessionEndTransports(); vi.useRealTimers(); executeHook.mockClear() })

class FakeSocket extends EventEmitter {
  readyState = 1
  sent: any[] = []
  send = vi.fn((frame: string) => { this.sent.push(JSON.parse(frame)) })
  close = vi.fn(() => { this.readyState = 3; this.emit('close', 1000, Buffer.from('')) })
}

function fixture(protocol: 1 | undefined = 1) {
  vi.useFakeTimers()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic', cwd: '' } as any,
    { webContents: { send: vi.fn() } } as any, 'tab')
  managers.push(manager)
  const socket = new FakeSocket()
  const internal = manager as any
  internal.ws = socket
  internal.dispatchMessage({ type: 'session:created', sessionId: 'pty-1', sessionEndProtocol: protocol })
  return { manager, socket }
}

const relayed = { type: 'hook:execute', requestId: 'r1', sessionId: 'pty-1', event: 'SessionEnd', command: 'marker', payload: {}, timeoutMs: 1000 }

it('does not wait for an acknowledgement unsupported by an older server', () => {
  const { manager, socket } = fixture()
  ;(manager as any).dispatchMessage({ type: 'session:created', sessionId: 'pty-1' })
  manager.disconnect({ endSession: true })
  expect(socket.close).toHaveBeenCalledOnce()
})

it('accepts the empty-session receipt when rebind races with session creation', () => {
  const { manager, socket } = fixture()
  manager.disconnectForRebind()
  ;(manager as any).dispatchMessage({ type: 'session:closed', sessionId: '', outcome: 'success' })
  expect(socket.close).toHaveBeenCalledOnce()
  expect((manager as any).handoffWait).toBeUndefined()
})

it.each([
  ['a modern server that will finish the session', 1, true, false],
  ['an older server', undefined, true, true],
  ['a fatal error without a promised receipt', 1, false, true],
] as const)('fatal session:error from %s', async (_name, protocol, awaitClosed, closesAtOnce) => {
  const { manager, socket } = fixture(protocol)
  ;(manager as any).dispatchMessage({ type: 'session:error', error: 'refused', ...(awaitClosed ? { awaitClosed } : {}) })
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
