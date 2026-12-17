import { testDirectorySync } from '../../../test-support/test-directory.mts'
// One turn end runs the same user hook on every engine: Stop for a finished
// turn, StopFailure (matcher = error type) for an API error, nothing for an
// interrupted turn — as Claude Code does natively.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { clearSession, listSession, registerSessionHooks } from './registry'
import { stopFailureError } from './turn-end'
import { hookCapability, selectEngineHooks } from './hook-capabilities'
import { antigravityUserHooks, registerAntigravityHooks } from './antigravity-hooks'
import { runObservedLifecycle, turnEndHook } from './bridge-lifecycle'
import { clearHookNotices } from './hook-notices'
import type { HookSettings } from './types'

const state = vi.hoisted(() => ({ root: '', dispatch: vi.fn() }))
vi.mock('./dispatcher', () => ({ dispatchHook: state.dispatch }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: (owner: string) => path.join(state.root, owner, 'user'),
  getProjectSyncDir: (owner: string) => path.join(state.root, owner, 'project'),
}))

const command = (name: string) => ({ type: 'command' as const, command: name })
const settings: HookSettings = {
  Stop: [{ hooks: [command('on-stop')] }],
  StopFailure: [{ matcher: 'rate_limit', hooks: [command('on-quota')] }, { hooks: [command('on-any-failure')] }],
}
const session = () =>
  ({
    id: 'turns',
    bearerHash: 'turns',
    tokenId: 't',
    cwd: '/work',
    launchConfig: { codexHookProtocol: 1 },
  }) as PtySession
/** What each dispatched hook received, by its command. */
const ran = () => state.dispatch.mock.calls.map((call) => ({ command: hookCommand(call[1] as string), input: call[2] }))
let commands = new Map<string, string>()
const hookCommand = (id: string) => commands.get(id)

beforeEach(() => {
  state.root = testDirectorySync(path.join(os.tmpdir(), 'turn-end-'))
  state.dispatch.mockReset().mockResolvedValue({ exitCode: 0, outcome: 'success', stdout: '', stderr: '' })
})
afterEach(() => {
  clearSession('turns')
  clearHookNotices('turns')
  fs.rmSync(state.root, { recursive: true, force: true })
})

describe('the end of a turn runs the same hook on every engine', () => {
  it.each([
    ['HTTP 429 RESOURCE_EXHAUSTED', 'rate_limit'],
    ["You've hit your usage limit. Upgrade to Pro", 'rate_limit'],
    ['401 Unauthorized: token expired', 'authentication_failed'],
    ['402 Payment Required', 'billing_error'],
    ['The model `gpt-x` does not exist or you do not have access', 'model_not_found'],
    ['529 Overloaded', 'server_error'],
    ['400 Bad Request: invalid_request_error', 'invalid_request'],
    ['something odd', 'unknown'],
  ])('%s is StopFailure error %s', (message, error) => {
    expect(stopFailureError(message)).toBe(error)
  })

  it.each(['claude', 'codex', 'antigravity'] as AgentEngineId[])(
    '%s: StopFailure is executable, not reported as unavailable',
    (engine) => {
      expect(hookCapability(engine, 'StopFailure').mode).not.toBe('unavailable')
      expect(selectEngineHooks(engine, settings, { kind: 'user', client: true }).notices).toEqual([])
    },
  )

  it('ChatGPT: a failed turn runs StopFailure by error type and no Stop; an interrupted turn runs nothing', async () => {
    const own = session()
    const selected = selectEngineHooks('codex', settings, { kind: 'user', client: true })
    const registered = registerSessionHooks(own.id, selected.hooks, { kind: 'user', client: true })
    commands = new Map([...registered.values()].map((hook) => [hook.id, (hook.handler as { command: string }).command]))
    for (const hook of registered.values()) hook.bridgeHook = true
    await runObservedLifecycle(own, turnEndHook('interrupted'))
    expect(ran()).toEqual([])
    await runObservedLifecycle(own, turnEndHook('failed', 'You have hit your usage limit (429)'))
    expect(ran()).toEqual([
      { command: 'on-quota', input: expect.objectContaining({ hook_event_name: 'StopFailure', error: 'rate_limit' }) },
      { command: 'on-any-failure', input: expect.objectContaining({ hook_event_name: 'StopFailure' }) },
    ])
    expect(ran()[0]!.input).toMatchObject({ error_details: 'You have hit your usage limit (429)' })
    state.dispatch.mockClear()
    await runObservedLifecycle(own, turnEndHook('failed', 'stream disconnected: 503 Service Unavailable'))
    expect(ran()).toEqual([{ command: 'on-any-failure', input: expect.objectContaining({ error: 'server_error' }) }])
    state.dispatch.mockClear()
    await runObservedLifecycle(own, turnEndHook('completed'))
    expect(ran()).toEqual([{ command: 'on-stop', input: expect.objectContaining({ hook_event_name: 'Stop' }) }])
  })

  it("Antigravity: agy's Stop ERROR runs StopFailure, USER_CANCELED nothing, an idle Stop runs Stop", async () => {
    const own = session()
    const target = path.join(state.root, 'turns', 'user', 'settings.json')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, JSON.stringify({ hooks: settings }))
    registerAntigravityHooks(own)
    commands = new Map(listSession(own.id).map((hook) => [hook.id, (hook.handler as { command: string }).command]))
    const conversationId = 'native-a'
    await antigravityUserHooks(own, 'Stop', { conversationId, terminationReason: 'USER_CANCELED', fullyIdle: true })
    expect(ran()).toEqual([])
    // A hook blocking a failed turn cannot continue it: StopFailure output is ignored.
    state.dispatch.mockResolvedValue({ exitCode: 2, outcome: 'success', stdout: '', stderr: 'retry' })
    const answer = await antigravityUserHooks(own, 'Stop', {
      conversationId,
      terminationReason: 'ERROR',
      error: 'HTTP 429 RESOURCE_EXHAUSTED',
    })
    expect(answer).toEqual({})
    expect(ran().map((call) => call.command)).toEqual(['on-quota', 'on-any-failure'])
    expect(ran()[0]!.input).toMatchObject({
      hook_event_name: 'StopFailure',
      session_id: conversationId,
      error: 'rate_limit',
      error_details: 'HTTP 429 RESOURCE_EXHAUSTED',
    })
    state.dispatch.mockReset().mockResolvedValue({ exitCode: 0, outcome: 'success', stdout: '', stderr: '' })
    await antigravityUserHooks(own, 'Stop', { conversationId, fullyIdle: true })
    expect(ran()).toEqual([{ command: 'on-stop', input: expect.objectContaining({ hook_event_name: 'Stop' }) }])
  })
})
