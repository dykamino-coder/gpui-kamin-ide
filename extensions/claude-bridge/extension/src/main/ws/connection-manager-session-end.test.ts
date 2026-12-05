import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('../plugin-monitors', () => ({ handleMonitorTriggerCommand: vi.fn(async () => false) }))
const executeHook = vi.fn(async () => ({ stdout: 'ok', stderr: '', exitCode: 0, outcome: 'success', durationMs: 3 }))
vi.mock('../hooks/executor', () => ({ executeHook }))
import { ConnectionManager } from './connection-manager'
import { endSessionEndLingers, SESSION_END_HOOK_WINDOW_MS } from './session-end-linger'

// BR-18A: on a tab close the client sent `session:end` and closed its socket in
// the same tick, so the server's relay of the session's own local SessionEnd
// hook found no client and the hook never ran.

const managers: ConnectionManager[] = []
afterEach(() => { managers.splice(0).forEach(m => m.dispose()); vi.useRealTimers(); executeHook.mockClear() })

class FakeSocket extends EventEmitter {
  readyState = 1
  sent: any[] = []
  send = vi.fn((frame: string) => { this.sent.push(JSON.parse(frame)) })
  close = vi.fn(() => { this.readyState = 3; this.emit('close', 1000, Buffer.from('')) })
}

function fixture(engine = 'claude') {
  vi.useFakeTimers()
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic', cwd: '' } as any,
    { webContents: { send: publish }, isDestroyed: () => false } as any, 'tab')
  managers.push(manager)
  const socket = new FakeSocket()
  const internal = manager as any
  internal.ws = socket
  internal.dispatchMessage({ type: 'session:created', sessionId: 'pty-1', engine })
  return { manager, socket, internal, publish }
}

const relayed = { type: 'hook:execute', requestId: 'r1', sessionId: 'pty-1', event: 'SessionEnd', command: 'marker', payload: {}, timeoutMs: 1000 }

it.each(['claude', 'codex', 'antigravity'])('keeps %s fatal teardown reachable for its final hook and visible notice', async engine => {
  const { manager, socket, internal, publish } = fixture(engine)
  internal.dispatchMessage({ type: 'session:conversation-id', sessionId: 'pty-1', conversationId: 'conversation-1', revision: 1 })
  internal.dispatchMessage({ type: 'session:error', error: 'CLI failed' })
  expect(socket.close).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(900)
  internal.dispatchMessage({ type: 'session:exit', code: 1 })
  expect(manager.getState()).toMatchObject({ status: 'error', sessionId: 'pty-1', error: 'CLI failed' })
  internal.dispatchMessage(relayed)
  await vi.advanceTimersByTimeAsync(0)
  expect(executeHook).toHaveBeenCalledOnce()
  expect(socket.sent.at(-1)).toMatchObject({ type: 'hook:response', requestId: 'r1', result: { outcome: 'success' } })
  const notice = { type: 'system', uuid: 'hook-notice', message: { content: 'Hook SessionEnd could not run: command failed' } }
  internal.dispatchMessage({ type: 'jsonl:entries', sessionId: 'pty-1', conversationId: 'conversation-1', revision: 1, entries: [notice], replay: true })
  await vi.advanceTimersByTimeAsync(50)
  expect(publish).toHaveBeenCalledWith('jsonl-entries', 'tab', [notice])
  expect(socket.close).not.toHaveBeenCalled()
})

it('bounds fatal teardown even when the server repeats the failure or never exits', async () => {
  const { socket, internal } = fixture()
  internal.dispatchMessage({ type: 'session:error', error: 'first failure' })
  await vi.advanceTimersByTimeAsync(SESSION_END_HOOK_WINDOW_MS)
  internal.dispatchMessage({ type: 'session:error', error: 'repeated failure' })
  await vi.advanceTimersByTimeAsync(SESSION_END_HOOK_WINDOW_MS - 1)
  expect(socket.close).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(socket.close).toHaveBeenCalledExactlyOnceWith(1011, 'Session error')
})

it('cancels fatal teardown timers on explicit disconnect', async () => {
  const { manager, socket, internal } = fixture()
  internal.dispatchMessage({ type: 'session:error', error: 'failure' })
  manager.disconnect()
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(2 * SESSION_END_HOOK_WINDOW_MS)
  expect(socket.close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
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

it('closes the socket when the window ends, and never later than a running hook', async () => {
  const { manager, socket } = fixture()
  let finish!: () => void
  executeHook.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 1 })
  }))
  manager.disconnect({ endSession: true })
  socket.emit('message', Buffer.from(JSON.stringify(relayed)))
  await vi.advanceTimersByTimeAsync(SESSION_END_HOOK_WINDOW_MS)
  expect(socket.close).not.toHaveBeenCalled()
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(socket.sent.at(-1)).toMatchObject({ type: 'hook:response', requestId: 'r1' })
  expect(socket.close).toHaveBeenCalledOnce()
})

it('closes an idle ended socket at the end of the window', async () => {
  const { manager, socket } = fixture()
  manager.disconnect({ endSession: true })
  await vi.advanceTimersByTimeAsync(SESSION_END_HOOK_WINDOW_MS - 1)
  expect(socket.close).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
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
  endSessionEndLingers()
  expect(socket.close).toHaveBeenCalledOnce()
  endSessionEndLingers()
  await vi.advanceTimersByTimeAsync(SESSION_END_HOOK_WINDOW_MS)
  expect(socket.close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
