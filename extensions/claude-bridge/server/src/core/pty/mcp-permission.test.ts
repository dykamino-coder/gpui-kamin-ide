import { afterEach, expect, it, vi } from 'vitest'
import { clearSession, listSession } from '../hooks/registry'
import { setup, sid } from './permission-test-client.test-support'
import { mcpTasks } from './mcp-tasks'
import { offerTaskPermission, permissionCheck, permissionOffer } from '../hooks/permission-request'
import { sendMcpCall, handleMcpResponse, rejectPendingForSession } from './session-mcp-call'
import { checkMcpPermission } from './mcp-permission'
import { runPlanModeTool } from './plan-mode-gateway'
import type { EngineDriver } from './engine-driver'

vi.mock('../hooks/audit-log', () => ({ appendExecution: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
  clearSession(sid)
  rejectPendingForSession(sid, 'test cleanup')
})

it.each(['codex', 'antigravity'] as const)(
  '%s uses the delivered input once and still requires user consent',
  async (engine) => {
    const { session, frames } = setup(
      engine,
      JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
      }),
    )
    const input = { file_path: 'notes.txt', content: 'example' }
    const result = sendMcpCall(session, 'Write', input, undefined, 'req')
    expect(frames[0]).toMatchObject({ type: 'mcp:call', permissionHook: true })
    expect(permissionOffer(session, 'Read')).toEqual({})
    await checkMcpPermission(session, 'req')
    expect(frames[1]).toMatchObject({
      type: 'hook:execute',
      codexToolHook: { source: 'user' },
      payload: {
        hook_event_name: 'PermissionRequest',
        session_id: 'conversation',
        tool_name: 'Write',
        tool_input: input,
      },
    })
    expect(frames[2]).toMatchObject({ type: 'mcp:permission-result', requestId: 'req', ask: true })
    await checkMcpPermission(session, 'req')
    expect(frames.at(-1).ask).toBe(false)
    expect(frames.filter((m) => m.type === 'hook:execute')).toHaveLength(1)
    handleMcpResponse('req', 'done')
    expect(await result).toBe('done')
  },
)

it.each(['codex', 'antigravity'] as const)(
  '%s checks the original path on every settings hook call even with once',
  async (engine) => {
    const alias = engine === 'codex' ? 'mcp__bridge__Write' : 'mcp_bridge_Write'
    const { session, frames } = setup(engine, '', 0, alias, 'Write(./private/**)')
    listSession(sid)[0]!.handler.once = true
    expect(permissionCheck(session, 'Write', { file_path: 'public/a' }, 'other')).toBeUndefined()
    expect(frames).toHaveLength(0)
    expect(await permissionCheck(session, 'Write', { file_path: 'private/a' }, 'match')).toBeUndefined()
    expect(frames).toHaveLength(1)
    expect(frames[0].payload).toMatchObject({ tool_name: alias, tool_use_id: 'match' })
    expect(permissionOffer(session, 'Write')).toEqual({ permissionHook: true })
    expect(await permissionCheck(session, 'Write', { file_path: 'private/b' }, 'again')).toBeUndefined()
    expect(frames).toHaveLength(2)
    expect(frames[1].payload).toMatchObject({ tool_name: alias, tool_use_id: 'again' })
  },
)

it.each(['codex', 'antigravity'] as const)(
  '%s applies a conditional veto only on matching commands',
  async (engine) => {
    const alias = engine === 'codex' ? 'mcp__bridge__Bash' : 'mcp_bridge_Bash'
    const { session, frames } = setup(engine, '', 2, '*', alias + '(git *)')
    expect(permissionOffer(session, 'Read')).toEqual({})
    expect(permissionOffer(session, 'Bash')).toEqual({ permissionHook: true })
    expect(permissionCheck(session, 'Read', {}, 'other')).toBeUndefined()
    expect(permissionCheck(session, 'Bash', { command: 'pwd' }, 'pwd')).toBeUndefined()
    expect(await permissionCheck(session, 'Bash', { command: 'git status' }, 'git')).toContain('denied')
    expect(frames).toHaveLength(1)
  },
)

it('dispatches both concurrent settings checks with once and keeps the hook available', async () => {
  const { session, frames } = setup('codex', '', 0, 'mcp__bridge__Write')
  listSession(sid)[0]!.handler.once = true
  const first = permissionCheck(session, 'Write', {}, 'one')
  const next = permissionCheck(session, 'Write', {}, 'two')
  expect(await Promise.all([first, next])).toEqual([undefined, undefined])
  expect(permissionOffer(session, 'Write')).toEqual({ permissionHook: true })
  expect(frames.map((frame) => frame.payload.tool_use_id).sort()).toEqual(['one', 'two'])
  expect(frames[0].payload.tool_name).toBe('mcp__bridge__Write')
})

it('keeps a settings check with once available after denial', async () => {
  const { session } = setup('antigravity', '', 2)
  listSession(sid)[0]!.handler.once = true
  expect(await permissionCheck(session, 'Write', {}, 'one')).toContain('denied')
  expect(permissionOffer(session, 'Write')).toEqual({ permissionHook: true })
})

it('does not run Claude or a leaving engine twice', () => {
  setup('codex')
  const { session } = setup('claude')
  expect(permissionCheck(session, 'Write', {}, 'req')).toBeUndefined()
  session.engine = 'antigravity'
  expect(permissionOffer(session, 'Write')).toEqual({})
})

it.each([
  ['exit code', '', 2],
  ['malformed', '{', 0],
  ['decision', '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny"}}}', 0],
  [
    'rewrite',
    '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow","updatedInput":{}}}}',
    0,
  ],
  ['error', '', 1],
] as const)('blocks %s without exposing hook output', async (_, stdout, code) => {
  const { session } = setup('codex', stdout, code)
  const reason = await permissionCheck(session, 'Write', {}, 'req')
  expect(reason).toBeTruthy()
  expect(reason).not.toContain('private')
})

it.each(['inactive', 'disconnect', 'active'] as const)(
  'rechecks the durable task after a slow permission hook (%s)',
  async (change) => {
    const { session, frames } = setup('codex')
    Object.assign(session, { mcpEndpoint: { id: 'owner' } })
    const snapshot = vi
      .spyOn(mcpTasks, 'permissionSnapshot')
      .mockResolvedValueOnce({ toolName: 'Write', input: {} })
      .mockImplementation(async () => {
        if (change === 'disconnect') session.mcpEndpoint = undefined
        if (change !== 'inactive') return { toolName: 'Write', input: undefined }
      })
    offerTaskPermission(session, 'req', 'Write')
    await checkMcpPermission(session, 'req')
    expect(frames[0].type).toBe('hook:execute')
    expect(frames[1]).toMatchObject({ type: 'mcp:permission-result', ask: change === 'active' })
    expect(snapshot.mock.calls).toEqual([
      ['owner', 'req', true],
      ['owner', 'req', false],
    ])
  },
)

it('does not ask about another socket’s call', async () => {
  const { session, frames } = setup('antigravity')
  const result = sendMcpCall(session, 'Write', {}, undefined, 'req')
  const other = setup('codex')
  await checkMcpPermission(other.session, 'req')
  expect(other.frames).toEqual([expect.objectContaining({ ask: false })])
  expect(frames).toHaveLength(1)
  handleMcpResponse('req', 'done')
  await result
})

it.each(['codex', 'antigravity'] as const)('%s respects a veto before displaying the plan card', async (engine) => {
  const { session } = setup(engine, '', 2, 'ExitPlanMode')
  const change = vi.fn()
  const result = await runPlanModeTool(
    session,
    { planModeGateway: change } as unknown as EngineDriver,
    'ExitPlanMode',
    { plan: 'Do work' },
    new AbortController().signal,
  )
  expect(result.isError).toBe(true)
  expect(session.pendingElicitations.size).toBe(0)
  expect(change).not.toHaveBeenCalled()
})
