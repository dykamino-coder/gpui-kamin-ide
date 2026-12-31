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

it.each(['claude', 'codex', 'antigravity'] as const)('keeps a visible sync failure across %s retries until this upload succeeds', async engine => {
  vi.useFakeTimers()
  const { m, internal, socket, frames } = manager({ engine })
  const { session } = internal
  const { link } = session
  link.factory = () => ({ ...socket })
  link.adopt(socket)
  const open = async () => {
    await session.start.begin(link.socket)
    session.dispatchMessage({ type: 'session:created', sessionId: 'live', engine, cliPending: true })
  }
  let upload = Promise.resolve(false)
  m.prepareHookSnapshot = explain => {
    explain?.('Check file access.')
    return upload
  }
  await open()
  await vi.advanceTimersByTimeAsync(400)
  const warning = { workspaceSyncFailed: true, workspaceSyncWait: 'Check file access. Retrying automatically.' }
  expect(m.getState()).toMatchObject(warning)
  expect(m.submitText('while waiting', 'retry-1')).toBe(true)
  const submissions = () => frames.filter(frame => frame.type === 'session:submitText')
  const published: ReturnType<typeof m.getState>[] = []
  const publish = session.connection.publishState.bind(session.connection)
  session.connection.publishState = () => { published.push(m.getState()); publish() }
  let obsolete!: (ok: boolean) => void
  upload = new Promise(resolve => { obsolete = resolve })
  await vi.advanceTimersByTimeAsync(14600)
  session.dispatchMessage({ type: 'session:error', fatal: true,
    error: 'Failed to resume session: Workspace configuration did not arrive before startup ended' })
  link.closed(1011, 'Session error')
  const redial = async () => {
    expect(m.getState().nextRetryAt).toBeDefined()
    await vi.advanceTimersByTimeAsync(m.getState().nextRetryAt! - Date.now())
    await open()
    expect(m.getState()).toMatchObject({ ...warning, status: 'connected' })
    expect(m.canSubmit()).toBe(false)
  }
  let complete!: (ok: boolean) => void
  upload = new Promise(resolve => { complete = resolve })
  await redial()
  obsolete(true)
  await vi.advanceTimersByTimeAsync(401)
  expect(m.getState()).toMatchObject(warning)
  complete(false)
  await vi.advanceTimersByTimeAsync(0)
  // A rejected configuration leaves the old socket open for the next dial.
  session.dispatchMessage({ type: 'session:error', fatal: false, configurationRejected: true, error: 'Sync failed' })
  upload = new Promise(resolve => { complete = resolve })
  await redial()
  await vi.advanceTimersByTimeAsync(280)
  for (const state of published) {
    expect(state).toMatchObject(warning)
    expect(['connected', 'connecting']).toContain(state.status)
  }
  expect(submissions()).toHaveLength(0)
  complete(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(published.at(-1)).not.toHaveProperty('workspaceSyncWait')
  expect(m.getState()).not.toHaveProperty('workspaceSyncFailed')
  expect(m.canSubmit()).toBe(true)
  expect(submissions()).toMatchObject([{ submissionId: 'retry-1', data: 'while waiting' }])
})

it('lets a refusal that stops retries replace the upload failure', async () => {
  vi.useFakeTimers()
  const { m, internal, socket } = manager({ engine: 'codex' })
  m.prepareHookSnapshot = async () => false
  internal.session.link.adopt(socket)
  await internal.session.start.begin(socket)
  await vi.advanceTimersByTimeAsync(400)
  expect(m.getState().workspaceSyncFailed).toBe(true)
  internal.session.dispatchMessage({ type: 'session:error', fatal: true, retry: false, error: 'Engine disabled' })
  internal.session.link.closed(1011, 'Session error')
  expect(m.getState()).toMatchObject({ status: 'error', error: 'Engine disabled' })
  expect(m.getState()).not.toHaveProperty('workspaceSyncWait')
})

it('stops a failed upload retry when the tab is closed', async () => {
  vi.useFakeTimers()
  const { m, internal, socket } = manager({ engine: 'codex' })
  m.prepareHookSnapshot = vi.fn(async () => false)
  internal.session.link.adopt(socket)
  await internal.session.start.begin(socket)
  await vi.advanceTimersByTimeAsync(500)
  m.disconnect()
  expect(m.getState()).not.toHaveProperty('workspaceSyncWait')
  await vi.advanceTimersByTimeAsync(10000)
  expect(m.prepareHookSnapshot).toHaveBeenCalledOnce()
})
