import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../pty/types'
import type { AgentEngineId } from '../../shared/agent-events'
import { clearSession, registerSessionHooks } from './registry'
import { hookCapability, selectEngineHooks } from './hook-capabilities'
import { clearHookNotices, hookNoticeEntries } from './hook-notices'
import { runObservedLifecycle } from './bridge-lifecycle'
import type { HookSettings } from './types'

const state = vi.hoisted(() => ({ dispatch: vi.fn() }))
vi.mock('./dispatcher', () => ({ dispatchHook: state.dispatch }))

const ok = { stdout: '', stderr: '', exitCode: 0, outcome: 'success' as const, durationMs: 1 }
const session = { id: 'lifecycle', cwd: '/work', tokenId: 'token' } as unknown as PtySession
const command = (name: string) => ({ type: 'command' as const, command: name })
const settings: HookSettings = {
  SessionStart: [
    { hooks: [command('any-start')] },
    { matcher: 'resume', hooks: [command('resume-only')] },
  ],
  Stop: [{ hooks: [command('on-stop')] }],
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

  it.each(['claude', 'antigravity'] as AgentEngineId[])(
    '%s: a native declaration is never run a second time by Bridge',
    async (engine) => {
      register(engine)
      await runObservedLifecycle(session, { event: 'SessionStart', source: 'startup' })
      await runObservedLifecycle(session, { event: 'Stop' })
      expect(state.dispatch).not.toHaveBeenCalled()
    },
  )

  it('no engine reports SessionStart or Stop as unavailable', () => {
    for (const engine of ['claude', 'codex', 'antigravity'] as AgentEngineId[])
      expect(selectEngineHooks(engine, settings, { kind: 'user', client: true }).notices).toEqual([])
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
})
