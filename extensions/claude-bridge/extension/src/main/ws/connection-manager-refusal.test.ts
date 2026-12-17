import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import {
  SESSION_LIMIT_CLOSE_CODE,
  SESSION_TAKEN_CLOSE_CODE,
  SESSION_TAKEN_NOTICE,
  stickyRefusal,
} from '@kamin/bridge-client/host'
import { ConnectionManager } from './kaminide-tab'

// BR-05B: a tab refused at the per-token session limit kept retrying with only
// "Reconnecting... (attempt N)": the 4002 reason was overwritten by the next state.

const managers: ConnectionManager[] = []
afterEach(() => { managers.splice(0).forEach(m => m.dispose()); vi.useRealTimers() })

function fixture() {
  vi.useFakeTimers()
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as any,
    { webContents: { send: publish } } as any, 'tab')
  managers.push(manager)
  vi.spyOn(manager, 'connect').mockImplementation(() => {})
  return { manager, internal: manager as any }
}

/** The socket `close` handler's two steps for a refused tab. */
function refusedClose(internal: any): void {
  internal.setState({ status: 'disconnected', error: 'Connection closed: 4002 Max sessions reached', closeCode: SESSION_LIMIT_CLOSE_CODE })
  internal.link.scheduleReconnect()
}

it('keeps the session-limit refusal on the tab through the reconnect states', () => {
  const { manager, internal } = fixture()
  refusedClose(internal)
  expect(manager.getState()).toMatchObject({ status: 'connecting', retryAttempt: 1, refusal: 'session-limit' })
  vi.advanceTimersByTime(1000)
  internal.setState({ status: 'connected' })
  expect(manager.getState().refusal).toBe('session-limit')
  refusedClose(internal)
  expect(manager.getState()).toMatchObject({ retryAttempt: 2, refusal: 'session-limit' })
})

it('clears the refusal once the tab connects', () => {
  const { manager, internal } = fixture()
  refusedClose(internal)
  internal.dispatchMessage({ type: 'session:created', sessionId: 'pty-1' })
  expect(manager.getState()).toMatchObject({ status: 'connected', refusal: undefined })
  internal.setState({ status: 'disconnected', closeCode: 1006 })
  expect(manager.getState().refusal).toBeUndefined()
})

it('carries a failed handshake through abnormal close and drops it on the next connection', () => {
  const { manager, internal } = fixture()
  internal.setState({ status: 'error', transportFailure: 'refused' })
  internal.core.closedByPeer(1006, '')
  expect(manager.getState()).toMatchObject({ status: 'connecting', retryAttempt: 1, transportFailure: 'refused' })
  internal.setState({ status: 'connected' })
  expect(manager.getState().transportFailure).toBeUndefined()
})

it('keeps the WebSocket close code without publishing the peer message to the UI', () => {
  const { internal } = fixture()
  const publish = internal.window.webContents.send
  internal.core.closedByPeer(1011, 'private upstream diagnostic')
  expect(publish).toHaveBeenCalledWith('connection-state-changed', 'tab', expect.objectContaining({ closeCode: 1011 }))
  expect(JSON.stringify(publish.mock.calls)).not.toContain('private upstream diagnostic')
})

it('names no refusal for other closes', () => {
  const { manager, internal } = fixture()
  internal.setState({ status: 'disconnected', closeCode: 1006 })
  internal.link.scheduleReconnect()
  expect(manager.getState().refusal).toBeUndefined()
})

it('drops the refusal on an intentional disconnect', () => {
  expect(stickyRefusal('session-limit', { status: 'disconnected' }, true)).toBeUndefined()
  expect(stickyRefusal('session-limit', { status: 'connecting' }, false)).toBe('session-limit')
  expect(stickyRefusal(undefined, { status: 'disconnected', closeCode: 4002 }, false)).toBe('session-limit')
})

const SIGNED_OUT = 'Antigravity is not signed in on this Bridge server. Ask an administrator to sign in from the dashboard.'

it('holds a refusal the server says would repeat: no new session per retry, the reason stays shown', () => {
  // Live 05.12: every retry of a refused new tab created one more session.
  const { manager, internal } = fixture()
  internal.dispatchMessage({ type: 'session:error', error: SIGNED_OUT, fatal: true, retry: false })
  internal.setState({ status: 'disconnected', closeCode: 1011 })
  internal.link.scheduleReconnect()
  expect(manager.getState()).toMatchObject({ status: 'error', error: SIGNED_OUT })
  vi.advanceTimersByTime(120_000)
  expect(manager.connect).not.toHaveBeenCalled()
  expect(manager.getState()).toMatchObject({ status: 'error', error: SIGNED_OUT })
  // The user's Retry starts again.
  manager.retryStoredConversation()
  expect(manager.connect).toHaveBeenCalledOnce()
})

it('keeps retrying after a refusal that may pass', () => {
  const { manager, internal } = fixture()
  internal.dispatchMessage({ type: 'session:error', error: 'Antigravity did not finish starting', fatal: true })
  vi.advanceTimersByTime(1000)
  expect(manager.connect).toHaveBeenCalledOnce()
})

it('uses the latest Bridge refusal and preserves a slot refusal through a transport retry', () => {
  const { manager, internal } = fixture()
  refusedClose(internal)
  internal.setState({ status: 'disconnected', closeCode: 1006 })
  internal.link.scheduleReconnect()
  expect(manager.getState().refusal).toBe('session-limit')
  internal.setState({ status: 'disconnected', closeCode: 4001, error: 'Invalid token' })
  expect(manager.getState()).toMatchObject({ closeCode: 4001, error: 'Invalid token' })
  expect(manager.getState().refusal).toBeUndefined()
  internal.link.scheduleReconnect()
  expect(manager.getState().refusal).toBeUndefined()
  refusedClose(internal)
  expect(manager.getState().refusal).toBe('session-limit')
})

it('does not take a chat back from the window that opened it later; Retry does', () => {
  // Two workspaces on one conversation evicted each other without end: each
  // reconnect made the server close the other one's socket.
  const { manager, internal } = fixture()
  internal.core.closedByPeer(SESSION_TAKEN_CLOSE_CODE, 'Session reattached from another client')
  expect(manager.getState()).toMatchObject({ status: 'error', error: SESSION_TAKEN_NOTICE })
  vi.advanceTimersByTime(600_000)
  expect(manager.connect).not.toHaveBeenCalled()
  manager.retryStoredConversation()
  expect(manager.connect).toHaveBeenCalledOnce()
})

it('reconnects by itself after any other close from the server side', () => {
  const { manager, internal } = fixture()
  internal.core.closedByPeer(1006, '')
  expect(manager.getState()).toMatchObject({ status: 'connecting', retryAttempt: 1 })
  vi.advanceTimersByTime(1000)
  expect(manager.connect).toHaveBeenCalledOnce()
})
