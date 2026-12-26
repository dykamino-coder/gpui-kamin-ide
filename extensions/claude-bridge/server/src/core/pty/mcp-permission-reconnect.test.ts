import { afterEach, expect, it, vi } from 'vitest'
import { clearSession } from '../hooks/registry'
import { offerTaskPermission } from '../hooks/permission-request'
import { mcpTasks } from './mcp-tasks'
import { checkMcpPermission } from './mcp-permission'
import { client, setup, sid } from './permission-test-client.test-support'
import { runPlanModeTool } from './plan-mode-gateway'
import type { EngineDriver } from './engine-driver'
import { handleMcpResponse, rejectPendingForSession, sendMcpCall } from './session-mcp-call'
import { reconcileReportedCalls } from './mcp-call-report'

vi.mock('../hooks/audit-log', () => ({ appendExecution: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
  clearSession(sid)
  rejectPendingForSession(sid, 'test cleanup')
})

it.each(['codex', 'antigravity'] as const)(
  '%s checks a redelivery independently of a completed check',
  async (engine) => {
    const { session, frames } = setup(engine)
    const result = sendMcpCall(session, 'Write', {}, undefined, 'req')
    await checkMcpPermission(session, 'req')
    expect(frames.at(-1).ask).toBe(true)
    const replacement = client('', 2)
    session.ws = replacement.ws as unknown as typeof session.ws
    reconcileReportedCalls(session, new Set(), undefined)
    await checkMcpPermission(session, 'req')
    handleMcpResponse('req', 'denied')
    await result
    expect(replacement.frames.map((f) => f.type)).toEqual(['mcp:call', 'hook:execute', 'mcp:permission-result'])
    expect(replacement.frames.at(-1)).toMatchObject({
      ask: false,
      reason: 'Permission denied by PermissionRequest hook',
    })
  },
)

it('a late result cannot silence a new delivery or repeat a check on the same socket', async () => {
  const { session, frames } = setup('codex', '', 2)
  const result = sendMcpCall(session, 'Write', {}, undefined, 'req')
  const old = checkMcpPermission(session, 'req')
  const replacement = client()
  session.ws = replacement.ws as unknown as typeof session.ws
  reconcileReportedCalls(session, new Set(), undefined)
  await Promise.all([old, checkMcpPermission(session, 'req'), checkMcpPermission(session, 'req')])
  handleMcpResponse('req', 'done')
  await result
  expect(frames.map((f) => f.type)).toEqual(['mcp:call', 'hook:execute'])
  expect(replacement.frames.map((f) => f.type)).toEqual(['mcp:call', 'hook:execute', 'mcp:permission-result'])
  expect(replacement.frames.at(-1).ask).toBe(true)
})

it('does not transfer permission for an ID the new socket never received', async () => {
  const { session } = setup('codex')
  const result = sendMcpCall(session, 'Write', {}, undefined, 'req')
  const replacement = client()
  session.ws = replacement.ws as unknown as typeof session.ws
  reconcileReportedCalls(session, new Set(['req']), undefined)
  await checkMcpPermission(session, 'req')
  handleMcpResponse('req', 'done')
  await result
  expect(replacement.frames).toEqual([expect.objectContaining({ ask: false })])
})

it('stops dispatching further local hooks when the call is cancelled', async () => {
  const { session, frames } = setup('antigravity')
  setup('antigravity')
  const controller = new AbortController()
  const result = sendMcpCall(session, 'Write', {}, controller.signal, 'req')
  const check = checkMcpPermission(session, 'req')
  controller.abort()
  await expect(result).rejects.toThrow()
  await check
  expect(frames.at(-1).ask).toBe(false)
  expect(frames.filter((f) => f.type === 'hook:execute')).toHaveLength(1)
})

it('checks durable task cancellation before continuing a hook chain', async () => {
  const { session, frames } = setup('codex')
  setup('codex')
  Object.assign(session, { mcpEndpoint: { id: 'owner' } })
  const snapshot = vi
    .spyOn(mcpTasks, 'permissionSnapshot')
    .mockResolvedValueOnce({ toolName: 'Write', input: {} })
    .mockResolvedValue(undefined)
  offerTaskPermission(session, 'req', 'Write')
  await checkMcpPermission(session, 'req')
  expect(frames.at(-1).ask).toBe(false)
  expect(frames.filter((f) => f.type === 'hook:execute')).toHaveLength(1)
  expect(snapshot).toHaveBeenCalledTimes(2)
})

it('stops dispatching further plan hooks when the turn is aborted', async () => {
  const { session, frames } = setup('codex', '', 0, 'ExitPlanMode')
  setup('codex', '', 0, 'ExitPlanMode')
  const controller = new AbortController()
  const result = runPlanModeTool(
    session,
    { planModeGateway: vi.fn() } as unknown as EngineDriver,
    'ExitPlanMode',
    { plan: 'work' },
    controller.signal,
  )
  controller.abort()
  expect((await result).isError).toBe(true)
  expect(frames.filter((f) => f.type === 'hook:execute')).toHaveLength(1)
  expect(session.pendingElicitations.size).toBe(0)
})

it('asks a question again in every restarted app until it is answered', async () => {
  const { session } = setup('codex')
  reconcileReportedCalls(session, new Set(), 'app-1')
  const result = sendMcpCall(session, 'AskUserQuestion', { question: 'Which color?' }, undefined, 'req')
  for (const app of ['app-2', 'app-3']) {
    const restarted = client()
    session.ws = restarted.ws as unknown as typeof session.ws
    reconcileReportedCalls(session, new Set(), app)
    expect(restarted.frames).toEqual([
      expect.objectContaining({ type: 'mcp:call', requestId: 'req', toolName: 'AskUserQuestion' }),
    ])
  }
  handleMcpResponse('req', 'Blue')
  expect(await result).toBe('Blue')
})
