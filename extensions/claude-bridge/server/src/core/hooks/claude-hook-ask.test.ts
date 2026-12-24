// Live 24.12 (server 6.3.275): in Bypass a PreToolUse hook answered `ask` on
// Bridge's Bash; no question appeared and the command ran. In Manual the
// question appeared without the hook's reason. The CLI's two hook calls and
// Bridge's tool call are driven here through their real routes.
import 'reflect-metadata'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('./dispatcher', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./dispatcher')>()),
  dispatchHook: vi.fn(),
}))

import { sessions } from '../pty/session-core'
import type { PtySession } from '../types/pty'
import { hookOffer, taskOffer } from './call-offer'
import { dispatchHook } from './dispatcher'
import { clearSession, registerSessionHooks } from './registry'
import { createHooksRoutes } from './routes'

const ID = 'hook-ask'
const app = createHooksRoutes()
let session: PtySession
let guard: string
let bridge: string

const says = (output: Record<string, unknown>) =>
  vi.mocked(dispatchHook).mockResolvedValue({
    exitCode: 0,
    outcome: 'success',
    stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...output } }),
    stderr: '',
    durationMs: 1,
  })
const asks = { permissionDecision: 'ask', permissionDecisionReason: 'Deploys need a person.' }
const relay = async (event: string, hookId: string, payload: Record<string, unknown>) => {
  const answer = await app.request(`/api/hooks/${ID}/${event}/${hookId}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer mcp-secret',
      'X-Bridge-Hook-Relay': 'command',
    },
    body: JSON.stringify({ hook_event_name: event, session_id: 'n', ...payload }),
  })
  const { result } = (await answer.json()) as { result: { stdout: string } }
  return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput?.decision?.behavior : undefined
}
const call = (input: object, mode = 'bypassPermissions', tool = 'mcp__user-tools__Bash') => ({
  tool_name: tool,
  tool_input: input,
  permission_mode: mode,
})
const cards = () => [...session.pendingElicitations.values()]

beforeEach(() => {
  session = {
    id: ID,
    engine: 'claude',
    ws: { readyState: 1, send: vi.fn() },
    tokenId: 'token-1',
    cwd: '/work',
    mcpToken: 'mcp-secret',
    pendingElicitations: new Map(),
  } as unknown as PtySession
  sessions.set(ID, session)
  const command = (text: string) => [{ hooks: [{ type: 'command' as const, command: text }] }]
  guard = [
    ...registerSessionHooks(ID, { PreToolUse: command('guard') }, { kind: 'project', projectPath: '/work' }).values(),
  ][0]!.id
  bridge = [...registerSessionHooks(ID, { PermissionRequest: command('true') }, { kind: 'bridge' }).values()][0]!.id
})
afterEach(() => {
  clearSession(ID)
  sessions.delete(ID)
})

it.each(['bypassPermissions', 'acceptEdits', 'default'])(
  "in %s a hook's ask waits for the person, with its reason, and is asked once",
  async (mode) => {
    says(asks)
    const input = { command: 'deploy' }
    await relay('PreToolUse', guard, call(input, mode))
    const answer = relay('PermissionRequest', bridge, call(input, mode))
    await expect.poll(() => cards().length).toBe(1)
    expect(cards()[0]).toMatchObject({
      toolName: 'Bash',
      message: 'deploy',
      permission: { input, always: false, reason: 'Deploys need a person.' },
    })
    cards()[0]!.resolve({ action: 'accept' })
    expect(await answer).toBe('allow')
    // The host is told, so its own policy card does not ask again; a resent request is the same call.
    expect(hookOffer(session, 'r1', 'Bash', input)).toMatchObject({ confirmed: true })
    expect(hookOffer(session, 'r1', 'Bash', input)).toMatchObject({ confirmed: true })
    // The answer covers that call only.
    expect(hookOffer(session, 'r2', 'Bash', input)).not.toHaveProperty('confirmed')
  },
)

it('a refused call is denied and nothing is told to the host', async () => {
  says(asks)
  const input = { command: 'deploy' }
  await relay('PreToolUse', guard, call(input))
  const answer = relay('PermissionRequest', bridge, call(input))
  await expect.poll(() => cards().length).toBe(1)
  cards()[0]!.resolve({ action: 'deny' })
  expect(await answer).toBe('deny')
  expect(taskOffer(session, { taskId: 't', toolName: 'Bash', input })).not.toHaveProperty('confirmed')
})

it('an answer whose call never came does not allow a call like it later', async () => {
  says(asks)
  const input = { command: 'deploy' }
  await relay('PreToolUse', guard, call(input))
  const answer = relay('PermissionRequest', bridge, call(input))
  await expect.poll(() => cards().length).toBe(1)
  cards()[0]!.resolve({ action: 'accept' })
  await answer
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 60_001)
  expect(hookOffer(session, 'late', 'Bash', input)).not.toHaveProperty('confirmed')
  clock.mockRestore()
})

it('asks about the arguments the hook changed the call to', async () => {
  says({ ...asks, updatedInput: { command: 'deploy --dry-run' } })
  await relay('PreToolUse', guard, call({ command: 'deploy' }))
  void relay('PermissionRequest', bridge, call({ command: 'deploy --dry-run' }))
  await expect.poll(() => cards()[0]?.permission).toMatchObject({ reason: 'Deploys need a person.' })
})

it("shows the hook's reason on a card for a tool the CLI runs itself", async () => {
  says(asks)
  const input = { prompt: 'look around' }
  await relay('PreToolUse', guard, call(input, 'bypassPermissions', 'Agent'))
  void relay('PermissionRequest', bridge, call(input, 'bypassPermissions', 'Agent'))
  await expect
    .poll(() => cards()[0])
    .toMatchObject({ toolName: 'Agent', permission: { reason: asks.permissionDecisionReason } })
})

it('two calls alike each wait for their own answer', async () => {
  says(asks)
  const input = { command: 'deploy' }
  await relay('PreToolUse', guard, call(input))
  await relay('PreToolUse', guard, call(input))
  void relay('PermissionRequest', bridge, call(input))
  void relay('PermissionRequest', bridge, call(input))
  await expect.poll(() => cards().length).toBe(2)
})

it("without a hook's ask the host's policy decides, and a later pass ends an earlier ask", async () => {
  const input = { command: 'deploy' }
  says(asks)
  await relay('PreToolUse', guard, call(input, 'default'))
  says({ permissionDecision: 'allow' })
  await relay('PreToolUse', guard, call(input, 'default'))
  expect(await relay('PermissionRequest', bridge, call(input, 'default'))).toBe('allow')
  expect(cards()).toEqual([])
  expect(hookOffer(session, 'r1', 'Bash', input)).not.toHaveProperty('confirmed')
})

// In Bypass the host allows everything, and the CLI asks only for an `ask` of a hook or of a rule.
it('in Bypass a question the CLI raises without a known hook is still put to the person', async () => {
  void relay('PermissionRequest', bridge, call({ command: 'deploy' }))
  await expect.poll(() => cards()[0]).toMatchObject({ toolName: 'Bash', permission: { always: false } })
})
