import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { AgentEngineId, AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { clearSession, registerSessionHooks } from './registry'
import { hookCapability, selectEngineHooks } from './hook-capabilities'
import { clearHookNotices, hookNoticeEntries } from './hook-notices'
import { pendingStart, runObservedLifecycle, runPromptSubmit } from './bridge-lifecycle'
import { observeAntigravitySubagents } from './antigravity-subagent-hooks'
import { codexSubagentHooks } from './codex-subagent-hooks'
import * as wake from './hook-wake'
import type { HookSettings } from './types'

const state = vi.hoisted(() => ({ dispatch: vi.fn() }))
vi.mock('./dispatcher', () => ({ dispatchHook: state.dispatch }))

const takeWake = vi.spyOn(wake, 'takeWake')
const ok = { stdout: '', stderr: '', exitCode: 0, outcome: 'success' as const, durationMs: 1 }
const session = { id: 'lifecycle', cwd: '/work', tokenId: 'token' } as unknown as PtySession
const command = (name: string) => ({ type: 'command' as const, command: name })
const settings: HookSettings = {
  SessionStart: [{ hooks: [command('any-start')] }, { matcher: 'resume', hooks: [command('resume-only')] }],
  Stop: [{ hooks: [command('on-stop')] }],
  PreCompact: [{ matcher: 'manual', hooks: [command('before-manual')] }],
  PostCompact: [{ hooks: [command('after-any')] }],
  SubagentStart: [{ matcher: 'reviewer', hooks: [command('reviewer-start')] }],
  SubagentStop: [{ hooks: [command('any-stop')] }],
  TeammateIdle: [{ hooks: [command('idle')] }],
  Notification: [{ matcher: 'permission_prompt', hooks: [command('permission')] }],
  UserPromptSubmit: [{ hooks: [command('prompt')] }],
}

/** Registration as every driver does it: the map marks Bridge-run hooks. */
function register(engine: AgentEngineId) {
  const selected = selectEngineHooks(engine, settings, { kind: 'user', client: true })
  const registered = registerSessionHooks(session.id, selected.hooks, { kind: 'user', client: true })
  for (const hook of registered.values())
    if (hookCapability(engine, hook.event).mode === 'bridge') hook.bridgeHook = true
}
const ran = () => state.dispatch.mock.calls.map((call) => call[2])

afterEach(() => {
  clearSession(session.id)
  clearHookNotices(session.id)
  state.dispatch.mockReset()
})

describe('lifecycle events Bridge observes for an engine without the callback', () => {
  it('ChatGPT: SessionStart and Stop are executed by Bridge, with the matcher on the start source', async () => {
    register('codex')
    state.dispatch.mockResolvedValue(ok)
    await runObservedLifecycle(session, { event: 'SessionStart', source: 'startup' })
    await runObservedLifecycle(session, { event: 'Stop' })
    expect(ran()).toEqual([
      { hook_event_name: 'SessionStart', session_id: 'lifecycle', cwd: '/work', source: 'startup' },
      { hook_event_name: 'Stop', session_id: 'lifecycle', cwd: '/work', stop_hook_active: false },
    ])
    state.dispatch.mockClear()
    await runObservedLifecycle(session, { event: 'SessionStart', source: 'resume' })
    expect(ran()).toHaveLength(2)
  })

  it('waits for startup rules in declaration order and consumes only the accepted generation', async () => {
    register('codex')
    let finish!: (result: typeof ok) => void
    state.dispatch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    state.dispatch.mockResolvedValueOnce({ ...ok, stdout: 'second' })
    const start = runObservedLifecycle(session, { event: 'SessionStart', source: 'resume' })
    const waiting = pendingStart(session)
    finish({ ...ok, stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: 'first' } }) })
    await start
    const attempt = await waiting
    expect(attempt?.context).toEqual(['first', 'second'])
    expect((await pendingStart(session))?.context).toEqual(attempt?.context)
    state.dispatch.mockResolvedValueOnce({ ...ok, stdout: 'new' })
    await runObservedLifecycle(session, { event: 'SessionStart', source: 'clear' })
    attempt!.delivered()
    const next = await pendingStart(session)
    expect(next?.context).toEqual(['new'])
    next!.delivered()
    expect(await pendingStart(session)).toBeUndefined()
  })

  it('uses just the time left since start and keeps late rules through an earlier receipt', async () => {
    register('codex')
    vi.useFakeTimers()
    try {
      const late = Promise.withResolvers<typeof ok>()
      state.dispatch.mockReturnValueOnce(late.promise)
      state.dispatch.mockResolvedValueOnce({ ...ok, stdout: 'ready' })
      const work = runObservedLifecycle(session, { event: 'SessionStart', source: 'resume' })
      await vi.advanceTimersByTimeAsync(4200)
      const waiting = pendingStart(session)
      await vi.advanceTimersByTimeAsync(799)
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      const first = await waiting
      expect(first?.context).toEqual(['ready'])
      late.resolve({ ...ok, stdout: 'late' })
      await work
      first!.delivered()
      const next = await pendingStart(session)
      expect(next?.context).toEqual(['late'])
      next!.delivered()
      expect(await pendingStart(session)).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ChatGPT: the Stop hooks of a turn a hook asked for are told so, once', async () => {
    register('codex')
    state.dispatch.mockResolvedValue(ok)
    takeWake.mockReturnValueOnce(true)
    await runObservedLifecycle(session, { event: 'Stop' })
    await runObservedLifecycle(session, { event: 'Stop' })
    expect(ran().map((payload) => payload.stop_hook_active)).toEqual([true, false])
  })

  it.each(['claude', 'antigravity'] as AgentEngineId[])(
    '%s: a native declaration is never run a second time by Bridge',
    async (engine) => {
      register(engine)
      await runObservedLifecycle(session, { event: 'SessionStart', source: 'startup' })
      await runObservedLifecycle(session, { event: 'Stop' })
      expect(state.dispatch).not.toHaveBeenCalled()
    },
  )

  it('every engine runs every one of these events', () => {
    for (const engine of ['claude', 'codex', 'antigravity'] as AgentEngineId[])
      expect(
        selectEngineHooks(engine, settings, { kind: 'user', client: true }).notices.map((notice) => notice.event),
        engine,
      ).toEqual([])
  })

  it("ChatGPT: a subagent thread's turn starts and stops it, matched by its role, with its last message", async () => {
    register('codex')
    state.dispatch.mockResolvedValue(ok)
    const hear = codexSubagentHooks(session)
    const at = { threadId: 'x', at: 0 }
    hear('c1', { ...at, kind: 'turn.started', turnId: 't' } as AgentEvent, 'reviewer')
    hear('c1', { ...at, kind: 'message.assistant', id: 'm', turnId: 't', text: 'all good' } as AgentEvent, 'reviewer')
    hear('c1', { ...at, kind: 'turn.completed', turnId: 't' } as AgentEvent, 'reviewer')
    // A subagent without a role is codex's `default`: the `reviewer` matcher skips its start.
    hear('c2', { ...at, kind: 'turn.started', turnId: 'u' } as AgentEvent, null)
    hear('c2', { ...at, kind: 'session.exited', code: null, signal: null } as AgentEvent)
    // An event of a subagent not in a turn starts and stops nothing.
    hear('c2', { ...at, kind: 'turn.completed', turnId: 'u' } as AgentEvent)
    await vi.waitFor(() => expect(state.dispatch).toHaveBeenCalledTimes(3))
    expect(ran()).toEqual([
      {
        hook_event_name: 'SubagentStart',
        session_id: 'lifecycle',
        cwd: '/work',
        agent_id: 'c1',
        agent_type: 'reviewer',
      },
      expect.objectContaining({
        hook_event_name: 'SubagentStop',
        agent_id: 'c1',
        agent_type: 'reviewer',
        last_assistant_message: 'all good',
      }),
      expect.objectContaining({ hook_event_name: 'SubagentStop', agent_id: 'c2', agent_type: 'default' }),
    ])
  })

  it('a failing hook gives one notice however many turns it fails', async () => {
    register('codex')
    state.dispatch.mockResolvedValue({ ...ok, exitCode: 1, outcome: 'error', stderr: 'boom' })
    for (let turn = 0; turn < 3; turn++) await runObservedLifecycle(session, { event: 'Stop' })
    const entries = hookNoticeEntries(session.id)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.content).toContain('Stop')
  })

  it('a throwing relay is a failure notice, never an unhandled rejection', async () => {
    register('codex')
    state.dispatch.mockRejectedValue(new Error('socket gone'))
    await expect(runObservedLifecycle(session, { event: 'Stop' })).resolves.toBeUndefined()
    expect(hookNoticeEntries(session.id)).toHaveLength(1)
  })

  it('ChatGPT: compaction, notification and prompt hooks run from Bridge facts, matched as Claude matches them', async () => {
    register('codex')
    state.dispatch.mockResolvedValue(ok)
    await runObservedLifecycle(session, { event: 'PreCompact', trigger: 'auto' })
    await runObservedLifecycle(session, { event: 'PreCompact', trigger: 'manual' })
    await runObservedLifecycle(session, { event: 'PostCompact', trigger: 'auto' })
    await runObservedLifecycle(session, { event: 'Notification', notificationType: 'elicitation_dialog', message: 'q' })
    await runObservedLifecycle(session, { event: 'Notification', notificationType: 'permission_prompt', message: 'p' })
    expect(ran()).toEqual([
      {
        hook_event_name: 'PreCompact',
        session_id: 'lifecycle',
        cwd: '/work',
        trigger: 'manual',
        custom_instructions: '',
      },
      { hook_event_name: 'PostCompact', session_id: 'lifecycle', cwd: '/work', trigger: 'auto' },
      {
        hook_event_name: 'Notification',
        session_id: 'lifecycle',
        cwd: '/work',
        message: 'p',
        notification_type: 'permission_prompt',
      },
    ])
  })

  it('ChatGPT: UserPromptSubmit blocks the prompt or adds its context, as in Claude Code', async () => {
    register('codex')
    state.dispatch.mockResolvedValueOnce({ ...ok, stdout: 'plain context' })
    expect(await runPromptSubmit(session, 'hello')).toEqual({ context: ['plain context'] })
    expect(ran()[0]).toEqual({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'lifecycle',
      cwd: '/work',
      prompt: 'hello',
    })
    state.dispatch.mockResolvedValueOnce({
      ...ok,
      stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: 'json context' } }),
    })
    expect(await runPromptSubmit(session, 'hello')).toEqual({ context: ['json context'] })
    state.dispatch.mockResolvedValueOnce({ ...ok, exitCode: 2, stderr: 'no secrets' })
    expect(await runPromptSubmit(session, 'hello')).toMatchObject({ blocked: 'no secrets' })
    state.dispatch.mockResolvedValueOnce({ ...ok, stdout: JSON.stringify({ decision: 'block', reason: 'policy' }) })
    expect(await runPromptSubmit(session, 'hello')).toMatchObject({ blocked: 'policy' })
  })

  it("Antigravity: its invoke_subagent call starts and stops each subagent, matched by the subagent's type", async () => {
    register('antigravity')
    state.dispatch.mockResolvedValue(ok)
    const toolCall = {
      id: 'call-1',
      name: 'invoke_subagent',
      args: {
        Subagents: [
          { TypeName: 'reviewer', Role: 'Review', Prompt: 'a' },
          { TypeName: 'researcher', Prompt: 'b' },
        ],
      },
    }
    observeAntigravitySubagents(session, 'PreToolUse', { toolCall }, { decision: 'deny' })
    expect(state.dispatch).not.toHaveBeenCalled()
    observeAntigravitySubagents(session, 'PreToolUse', { toolCall }, {})
    observeAntigravitySubagents(session, 'PostToolUse', { toolCall }, {})
    observeAntigravitySubagents(session, 'PreToolUse', { toolCall: { id: 'x', name: 'view_file', args: {} } }, {})
    await vi.waitFor(() => expect(state.dispatch).toHaveBeenCalledTimes(3))
    expect(ran()).toEqual([
      {
        hook_event_name: 'SubagentStart',
        session_id: 'lifecycle',
        cwd: '/work',
        agent_id: 'call-1:0',
        agent_type: 'reviewer',
      },
      expect.objectContaining({ hook_event_name: 'SubagentStop', agent_id: 'call-1:0', agent_type: 'reviewer' }),
      expect.objectContaining({ hook_event_name: 'SubagentStop', agent_id: 'call-1:1', agent_type: 'researcher' }),
    ])
  })

  it('Claude: its own callbacks run these events, never Bridge', async () => {
    register('claude')
    await runObservedLifecycle(session, { event: 'PreCompact', trigger: 'manual' })
    await runObservedLifecycle(session, { event: 'Notification', notificationType: 'permission_prompt', message: 'p' })
    await runObservedLifecycle(session, { event: 'SubagentStart', agentId: 'a', agentType: 'reviewer' })
    expect(await runPromptSubmit(session, 'hello')).toEqual({ context: [] })
    expect(state.dispatch).not.toHaveBeenCalled()
  })
})
