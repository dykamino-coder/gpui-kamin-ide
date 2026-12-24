import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'

const state = vi.hoisted(() => ({ sessions: new Map<string, PtySession>(), work: vi.fn(() => 'turn') }))
vi.mock('./session-core', () => ({ sessions: state.sessions, destroySession: vi.fn() }))
vi.mock('./session-cli-control', () => ({ sessionCliControl: () => ({ liveWork: state.work }) }))
vi.mock('./session-mcp-call', () => ({ hasInflightMcpCall: () => false }))
vi.mock('./mcp-tasks', () => ({ mcpTasks: { hasWorkingOwner: () => false } }))
vi.mock('./commands', () => ({ runningShellCount: () => 0 }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), infoLog: vi.fn(), warnLog: vi.fn() }))
vi.mock('../logging/lifecycle', () => ({ lifecycleLog: vi.fn() }))

import { eventBus } from '../events/bus'
import { startSessionReaper, stopSessionReaper } from './session-reaper'
import { startConsoleShrinkSweep, stopConsoleShrinkSweep } from './console-shrink'
import { registerHibernationHandle } from './session-hibernation'
import { CommandFeed } from '../server/dashboard-feed'
import { boundSessionDeadline, sessionDeadline } from './session-policy'
import { sessionPolicyChanged } from './session-use'
import { runtimeCounterValues } from '../utils/runtime-counters'

describe('idle policy operation budget', () => {
  const cleanup: (() => void)[] = []
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-16T00:00:00Z'))
    vi.stubEnv('BRIDGE_IDLE_CONSOLE_SHRINK', '1')
    vi.stubEnv('BRIDGE_HIBERNATE_IDLE_MIN', '15')
    state.work.mockClear()
  })
  afterEach(() => {
    stopSessionReaper()
    stopConsoleShrinkSweep()
    for (const close of cleanup.splice(0)) close()
    state.sessions.clear()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  function sessions(count: number) {
    return Array.from({ length: count }, (_, i) => {
      const session = {
        id: `idle-${i}`,
        state: 'running',
        createdAt: new Date(),
        lastActivityAt: new Date(),
        lastResizeAt: Date.now(),
        consoleShrunk: false,
        childSessions: [],
        pendingElicitations: new Map(),
        pty: { cols: 120, resize: vi.fn() },
      } as unknown as PtySession
      state.sessions.set(session.id, session)
      return session
    })
  }

  it('wakes a blocked policy once, advances its expiry and cancels it on close', () => {
    let due: number | undefined
    const check = vi.fn(() => due)
    const close = sessionDeadline('blocked', 'test.policy', check)
    cleanup.push(close)
    vi.advanceTimersByTime(1)
    expect(check).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    due = Date.now() + 10_000
    sessionPolicyChanged('blocked')
    sessionPolicyChanged('blocked')
    vi.advanceTimersByTime(1)
    expect(check).toHaveBeenCalledTimes(2)
    due = Date.now() + 100
    sessionPolicyChanged('blocked')
    vi.advanceTimersByTime(1)
    expect(check).toHaveBeenCalledTimes(3)
    due = undefined
    vi.advanceTimersByTime(100)
    expect(check).toHaveBeenCalledTimes(4)
    close()
    sessionPolicyChanged('blocked')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('transfers a socket policy and removes the previous session observer', () => {
    const [first, second] = sessions(2)
    let id: string | null = first!.id
    const check = vi.fn(() => undefined)
    const close = boundSessionDeadline(() => id, 'test.bound', check)
    cleanup.push(close)
    vi.advanceTimersByTime(1)
    id = second!.id
    close.refresh()
    vi.advanceTimersByTime(1)
    expect(check).toHaveBeenLastCalledWith(second, expect.any(Number))
    check.mockClear()
    sessionPolicyChanged(first!.id)
    vi.advanceTimersByTime(1)
    expect(check).not.toHaveBeenCalled()
    close()
    sessionPolicyChanged(second!.id)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['claude', 'codex', 'agy'])('releases %s sleep observers across 20 wake cycles', (engine) => {
    const [session] = sessions(1)
    session!.engine = engine as PtySession['engine']
    let id: string | null = session!.id
    const close = registerHibernationHandle({ awakeSessionId: () => id, hibernate: () => false })
    cleanup.push(close)
    const counters = () => {
      const values = runtimeCounterValues()
      return {
        handles: values.hibernationHandles,
        pressure: values.hibernationPressureListeners,
        sessions: values.sessionPolicySessions,
        observers: values.sessionPolicyObservers,
        shared: values.sessionPolicySharedListeners,
      }
    }
    const awake = { handles: 1, pressure: 1, sessions: 1, observers: 1, shared: 4 }
    const asleep = { handles: 1, pressure: 1, sessions: 0, observers: 0, shared: 0 }
    for (let cycle = 0; cycle < 20; cycle++) {
      vi.advanceTimersByTime(1)
      expect(counters()).toEqual(awake)
      id = null
      close.refresh()
      state.sessions.delete(session!.id)
      expect(counters()).toEqual(asleep)
      expect(vi.getTimerCount()).toBe(0)
      // Old session activity must neither reattach the policy nor arm a timer.
      sessionPolicyChanged(session!.id)
      eventBus.emit('session:updated', { sessionId: session!.id })
      expect(vi.getTimerCount()).toBe(0)
      state.sessions.set(session!.id, session!)
      id = session!.id
      close.refresh()
    }
    close()
    expect(counters()).toEqual({ handles: 0, pressure: 0, sessions: 0, observers: 0, shared: 0 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([1, 5, 20])('does no repeated reaper reads for %i protected sessions', (count) => {
    sessions(count)
    startSessionReaper()
    vi.advanceTimersByTime(31 * 60_000)
    state.work.mockClear()
    vi.advanceTimersByTime(10 * 60_000)
    expect(state.work).not.toHaveBeenCalled()
  })

  it.each([1, 5, 20])('does no repeated hibernation reads for %i protected sessions', (count) => {
    const awake = sessions(count).map((s) => {
      const awakeSessionId = vi.fn(() => s.id)
      cleanup.push(registerHibernationHandle({ awakeSessionId, hibernate: () => false }))
      return awakeSessionId
    })
    vi.advanceTimersByTime(16 * 60_000)
    awake.forEach((read) => read.mockClear())
    vi.advanceTimersByTime(10 * 60_000)
    expect(awake.reduce((sum, read) => sum + read.mock.calls.length, 0)).toBe(0)
  })

  it.each([1, 5, 20])('never rereads %i already shrunk consoles', (count) => {
    const reads = vi.fn(() => 120)
    for (const s of sessions(count)) Object.defineProperty(s.pty, 'cols', { get: reads })
    startConsoleShrinkSweep()
    vi.advanceTimersByTime(30_000)
    expect([...state.sessions.values()].every((s) => s.consoleShrunk)).toBe(true)
    reads.mockClear()
    vi.advanceTimersByTime(10 * 60_000)
    expect(reads).not.toHaveBeenCalled()
  })

  it('does not rebuild dashboard command snapshots while nothing changes', async () => {
    const all = sessions(20)
    const snapshot = vi.fn(async (s: PtySession) => ({ sessionId: s.id, commands: [] }))
    const feed = new CommandFeed({ sessions: () => all, snapshot, allowed: async () => true })
    cleanup.push(() => feed.dispose())
    feed.subscribe({ readyState: 1, bufferedAmount: 0, send: vi.fn() }, 'admin')
    await feed.tick()
    snapshot.mockClear()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(snapshot).not.toHaveBeenCalled()
    eventBus.emit('session:created', { sessionId: all[0]!.id })
    await vi.advanceTimersByTimeAsync(1)
    expect(snapshot).toHaveBeenCalledTimes(20)
  })
})
