import { afterEach, expect, it, vi } from 'vitest'
import { clearSession, listSession, registerSessionHooks } from './registry'
import { selectEngineHooks } from './hook-capabilities'
import { runObservedLifecycle } from './bridge-lifecycle'
import { interruptChildren, observeAntigravityChild, observeAntigravitySubagents } from './antigravity-subagent-hooks'
import type { PtySession } from '../types/pty'
import type { AntigravityTranscript } from '../pty/antigravity-transcript'

const dispatch = vi.hoisted(() => vi.fn(async () => ({ outcome: 'success', exitCode: 0 })))
vi.mock('./dispatcher', () => ({ dispatchHook: dispatch }))
vi.mock('../pty/antigravity-child-transcript', () => ({
  AntigravityChildTranscript: class {
    update() {}
  },
}))

function setup(engine: 'codex' | 'antigravity') {
  const session = { engine, id: 'idle-test', cliConversationId: 'parent', cwd: '/work' } as PtySession
  const source = { kind: 'user', client: true } as const
  const { hooks, notices } = selectEngineHooks(
    engine,
    {
      TeammateIdle: [{ hooks: [{ type: 'command', command: 'record-idle' }] }],
    },
    source,
  )
  expect(notices).toEqual([])
  for (const hook of registerSessionHooks(session.id, hooks, source).values()) {
    hook.bridgeHook = hook.codexToolHook = true
    if (engine === 'antigravity') hook.antigravityHook = true
  }
  return session
}

afterEach(() => {
  clearSession('idle-test')
  dispatch.mockClear()
})

it('runs the active engine’s settings declaration on every idle event even with once', async () => {
  const old = setup('codex')
  const current = setup('antigravity')
  const hooks = listSession(current.id)
  expect(hooks).toHaveLength(2)
  const active = hooks.find((h) => h.antigravityHook)!
  active.handler.once = true
  const idle = {
    event: 'TeammateIdle',
    agentId: 'c',
    agentType: 'reader',
    teammateName: 'Ada',
    teamName: 'parent',
  } as const
  await Promise.all([runObservedLifecycle(current, idle), runObservedLifecycle(current, idle)])
  await runObservedLifecycle(current, idle)
  expect(dispatch).toHaveBeenCalledTimes(3)
  for (const call of dispatch.mock.calls) expect(call).toContain(active.id)
  await runObservedLifecycle(old, idle)
  expect(dispatch).toHaveBeenCalledTimes(4)
  expect(dispatch.mock.calls[3]).toContain(hooks.find((hook) => hook !== active)!.id)
})

it('sends the Codex thread identity and nickname without inventing a duration', async () => {
  const session = setup('codex')
  await runObservedLifecycle(session, {
    event: 'TeammateIdle',
    agentId: 'c',
    agentType: 'reader',
    teammateName: 'Ada',
    teamName: 'parent',
  })
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(dispatch).toHaveBeenCalledWith(
    'idle-test',
    expect.any(String),
    {
      hook_event_name: 'TeammateIdle',
      session_id: 'parent',
      cwd: '/work',
      agent_id: 'c',
      agent_type: 'reader',
      teammate_name: 'Ada',
      team_name: 'parent',
    },
    expect.any(Function),
    undefined,
    { cwd: '/work' },
  )
})

it.each(['idle', 'ERROR', 'USER_CANCELED', 'interrupted', 'switched'] as const)(
  'checks the Antigravity child and terminal state before reporting %s',
  (reason) => {
    const session = setup('antigravity')
    const child = '00000000-1111-2222-3333-444444444444'
    const toolCall = { id: 'call', name: 'invoke_subagent', args: { TypeName: 'reader' } }
    const receipt = {
      conversationId: 'parent',
      toolCall,
      result: 'Created the following subagent:\n' + JSON.stringify({ conversationId: child }),
    }
    const childStopped = vi.fn()
    const transcript = { childStopped } as unknown as AntigravityTranscript
    const stop = (fullyIdle: boolean, nativeId = 'parent') =>
      observeAntigravityChild(
        session,
        { conversationId: child, fullyIdle, terminationReason: reason },
        { nativeId, transcript },
        'Stop',
      )
    stop(true)
    observeAntigravitySubagents(session, 'PreToolUse', receipt, {})
    observeAntigravitySubagents(session, 'PostToolUse', receipt, {})
    stop(true, 'foreign')
    if (reason === 'idle') stop(false)
    if (reason === 'interrupted') interruptChildren(session, { nativeId: 'parent', transcript })
    if (reason === 'switched') session.engine = 'codex'
    expect(dispatch).not.toHaveBeenCalled()
    stop(true)
    stop(true)
    expect(childStopped).toHaveBeenCalledTimes(1)
    if (reason === 'interrupted') expect(childStopped).toHaveBeenCalledWith(child, 'stopped')
    expect(dispatch).toHaveBeenCalledTimes(reason === 'idle' ? 1 : 0)
    if (reason === 'idle')
      expect(dispatch).toHaveBeenCalledWith(
        'idle-test',
        expect.any(String),
        expect.objectContaining({
          hook_event_name: 'TeammateIdle',
          agent_id: child,
          agent_type: 'reader',
          teammate_name: child,
          team_name: 'parent',
        }),
        expect.any(Function),
        undefined,
        { cwd: '/work' },
      )
  },
)
