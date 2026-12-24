import 'reflect-metadata'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { eventBus } from '../events/bus'
import type { PtySession } from '../types/pty'
import { runtimeCounterValues } from '../utils/runtime-counters'
import { clearSession, listSession, registerSessionHooks } from './registry'
import { captureSleepingSessionEnd } from './sleeping-session-end'

vi.mock('./dispatcher', () => ({
  dispatchHook: vi.fn(async () => ({ stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 0 })),
  cancelSessionLocalExecs: vi.fn(),
}))

const ids = new Set<string>()
const hookSessions = () => runtimeCounterValues().hookSessions ?? 0
afterEach(() => {
  for (const id of ids) clearSession(id)
  ids.clear()
})

function register(id: string, engine: PtySession['engine']) {
  ids.add(id)
  const hooks = registerSessionHooks(
    id,
    { SessionEnd: [{ hooks: [{ type: 'command', command: 'echo done', host: 'local' }] }] },
    { kind: 'user', client: true },
  )
  for (const hook of hooks.values()) {
    if (engine === 'codex') hook.codexToolHook = true
    if (engine === 'antigravity') hook.antigravityHook = true
  }
  return { id, engine, cwd: '/work', tokenId: 'token', cliConversationId: `conv-${id}` } as PtySession
}

describe('sleeping SessionEnd registry ownership', () => {
  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s releases its bucket after every sleeping close',
    async (engine) => {
      const baseline = hookSessions()
      const afterClose: number[] = []
      for (let cycle = 0; cycle < 20; cycle++) {
        const before = hookSessions()
        const session = register(`${engine}-${cycle}`, engine)
        const end = captureSleepingSessionEnd(session, () => null)
        expect(hookSessions()).toBe(before + 1)
        clearSession(session.id) // Normal engine teardown on hibernation.
        expect(hookSessions()).toBe(before)
        await end.run('close')
        expect(listSession(session.id)).toEqual([])
        afterClose.push(hookSessions() - baseline)
      }
      expect(afterClose).toEqual(Array(20).fill(0))
    },
  )

  it('leaves the end to a session that went on with the chat, also when that one is over by the deadline', async () => {
    const { dispatchHook } = await import('./dispatcher')
    vi.mocked(dispatchHook).mockClear()
    vi.useFakeTimers()
    try {
      let live = false
      const settle = (id: string) => {
        const end = captureSleepingSessionEnd(register(id, 'claude'), () => null)
        clearSession(id)
        end.runUnlessContinued(1000, Promise.resolve(), () => live)
      }
      settle('continued')
      eventBus.emit('session:created', { sessionId: 'another chat' })
      live = true
      eventBus.emit('session:created', { sessionId: 'the same chat' })
      live = false
      await vi.advanceTimersByTimeAsync(2000)
      expect(dispatchHook).not.toHaveBeenCalled()
      settle('left')
      eventBus.emit('session:created', { sessionId: 'another chat' })
      await vi.advanceTimersByTimeAsync(2000)
      expect(dispatchHook).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps registrations of the engine that joins during deferred close', async () => {
    const baseline = hookSessions()
    const session = register('shared-session', 'claude')
    const end = captureSleepingSessionEnd(session, () => null)
    clearSession(session.id)
    const closing = end.run('close')
    register(session.id, 'codex')
    const joining = listSession(session.id).filter((hook) => hook.codexToolHook)
    await closing
    expect(listSession(session.id)).toEqual(joining)
    expect(joining).toHaveLength(1)
    expect(hookSessions()).toBe(baseline + 1)
    clearSession(session.id)
    expect(hookSessions()).toBe(baseline)
  })
})
