import { afterEach, expect, it, vi } from 'vitest'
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

afterEach(() => { vi.useRealTimers() })

it.each(['claude', 'codex', 'antigravity'] as const)('holds a new %s launch for an automatic retry', async engine => {
  vi.useFakeTimers()
  const { m, internal, socket, frames } = manager({ engine })
  m.prepareHookSnapshot = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  internal.session.identity.conversationId = null
  internal.session.link.adopt(socket)
  const start = internal.session.start.begin(socket)
  await vi.advanceTimersByTimeAsync(399)
  expect(m.getState()).not.toHaveProperty('workspaceSyncWait')
  expect(frames).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(m.getState()).toMatchObject({ workspaceSyncFailed: true, workspaceSyncWait: expect.stringContaining('Retrying') })
  await vi.advanceTimersByTimeAsync(600)
  await start
  expect(frames).toMatchObject([{ type: 'session:create', hookSyncFailed: false }])
  expect(m.getState()).not.toHaveProperty('workspaceSyncFailed')
  expect(m.getState()).not.toHaveProperty('workspaceSyncWait')
})

it.each([false, true])('keeps the message local during recovery and releases it once (live %s)', async live => {
  vi.useFakeTimers()
  const { m, internal, socket, frames } = manager({ engine: 'claude' })
  let ok = false
  m.prepareHookSnapshot = async explain => {
    if (!ok) explain?.('Check file access.')
    return ok
  }
  internal.session.link.adopt(socket)
  await internal.session.start.begin(socket)
  expect(frames[0]).toMatchObject({ type: 'session:resume', configPending: true })
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'live', engine: 'claude', reattached: live, cliPending: !live })
  if (live) internal.session.dispatchMessage({ type: 'session:config-request', attachId: 'a1' })
  await vi.advanceTimersByTimeAsync(410)
  expect(m.getState().workspaceSyncWait).toContain('Check file access.')
  expect(m.canSubmit()).toBe(false)
  expect(m.submitText('typed meanwhile', 's1')).toBe(true)
  const sent = () => frames.filter(f => ['session:submitText', 'session:config-ready'].includes(String(f.type)))
  expect(sent()).toEqual([])
  ok = true
  await vi.advanceTimersByTimeAsync(6500)
  expect(m.canSubmit()).toBe(true)
  expect(m.getState()).not.toHaveProperty('workspaceSyncWait')
  expect(sent()).toMatchObject([
    { type: 'session:config-ready', hookSyncFailed: false, ...(live && { attachId: 'a1' }) },
    { type: 'session:submitText', submissionId: 's1', data: 'typed meanwhile' },
  ])
})

it('stops a failed upload retry when the tab is closed', async () => {
  vi.useFakeTimers()
  const { m, internal, socket } = manager({ engine: 'codex' })
  m.prepareHookSnapshot = vi.fn(async () => false)
  internal.session.link.adopt(socket)
  await internal.session.start.begin(socket)
  await vi.advanceTimersByTimeAsync(500)
  m.disconnect()
  await vi.advanceTimersByTimeAsync(10000)
  expect(m.prepareHookSnapshot).toHaveBeenCalledOnce()
})
