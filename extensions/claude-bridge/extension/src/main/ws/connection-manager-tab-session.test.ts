import { expect, it, vi } from 'vitest'
import { manager } from './connection-test-manager'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))

// A tab without a conversation names the session it had when its socket comes
// back, so the server keeps one session per tab instead of an orphan per drop.
it('names the previous session in every create after the first', async () => {
  const { internal, socket, frames } = manager({ engine: 'antigravity' })
  internal.session.identity.conversationId = null
  internal.session.link.adopt(socket)
  await internal.session.start.begin(socket)
  expect(frames.at(-1)).toMatchObject({ type: 'session:create' })
  expect(frames.at(-1)).not.toHaveProperty('previousSessionId')
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'first', engine: 'antigravity' })
  internal.session.setState({ status: 'connecting' })
  await internal.session.start.begin(socket)
  expect(frames.at(-1)).toMatchObject({ type: 'session:create', previousSessionId: 'first' })
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'second', engine: 'antigravity' })
  await internal.session.start.begin(socket)
  expect(frames.at(-1)).toMatchObject({ type: 'session:create', previousSessionId: 'second' })
})

const syncStates = (send: ReturnType<typeof vi.fn>) =>
  send.mock.calls.filter(([channel]) => channel === 'connection-state-changed').map(([, , state]) => state)

it('shows a failed workspace upload on the connection state until a later one succeeds', async () => {
  const { m, internal, socket, frames } = manager({ engine: 'claude' })
  const send = internal.session.window.webContents.send as ReturnType<typeof vi.fn>
  const uploads = [false, false, true]
  internal.prepareHookSnapshot = vi.fn(async () => uploads.shift())
  internal.session.identity.conversationId = null
  internal.session.link.adopt(socket)
  await internal.session.start.begin(socket)
  expect(frames.at(-1)).toMatchObject({ type: 'session:create', hookSyncFailed: true })
  expect(m.getState().workspaceSyncFailed).toBe(true)
  const failed = syncStates(send).at(-1)
  expect(failed).toMatchObject({ workspaceSyncFailed: true })
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'live', engine: 'claude' })
  expect(m.getState().workspaceSyncFailed).toBe(true)

  // The server asks again (its 5 s retry): still failing, then the upload works.
  internal.session.dispatchMessage({ type: 'session:config-request', attachId: 'a1' })
  await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ type: 'session:config-ready', hookSyncFailed: true }))
  expect(m.getState().workspaceSyncFailed).toBe(true)
  internal.session.dispatchMessage({ type: 'session:config-request', attachId: 'a2' })
  await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ type: 'session:config-ready', hookSyncFailed: false }))
  expect(m.getState()).not.toHaveProperty('workspaceSyncFailed')
  const cleared = syncStates(send).at(-1)
  expect(cleared).not.toHaveProperty('workspaceSyncFailed')
  expect(cleared.revision).toBeGreaterThan(failed.revision)
  // Sending was never held back by it.
  expect(m.submitText('typed meanwhile', 's1')).toBe(true)
})
