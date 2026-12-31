import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ working: false, turn: null as string | null }))
vi.mock('./session-cli-control', () => ({ sessionCliControl: () => ({ liveWork: () => state.turn }) }))
vi.mock('./session-core', () => ({ sessions: new Map(), destroySession: vi.fn() }))
vi.mock('./mcp-tasks', () => ({ mcpTasks: { hasWorkingOwner: () => state.working } }))
vi.mock('./session-mcp-call', () => ({ hasInflightMcpCall: () => false }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))
vi.mock('../logging/lifecycle', () => ({ lifecycleLog: vi.fn() }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn() }))

import { decideReap, type ReapableSession } from './session-reaper'

describe('background task reaper ownership', () => {
  const now = 100_000_000
  const session: ReapableSession = {
    id: 'pty',
    state: 'running',
    mcpEndpoint: { id: 'owner' },
    createdAt: new Date(now - 60 * 60_000),
    lastActivityAt: new Date(now - 40 * 60_000),
  }
  it('a visible console prevents idle timeout but retains the lifetime limit', () => {
    const visible = { ...session, consoleVisible: true }
    expect(decideReap(visible, now)).toBeNull()
    expect(decideReap(visible, now + 24 * 60 * 60_000)).toBe('max_lifetime')
    expect(decideReap(session, now)).toBe('idle_timeout')
  })

  it('keeps an idle-looking session while its task executes, then releases it', () => {
    state.working = true
    expect(decideReap(session, now)).toBeNull()
    state.working = false
    expect(decideReap(session, now)).toBe('idle_timeout')
  })
  it('preserves startup bounds during a task', () => {
    state.working = true
    expect(decideReap({ ...session, state: 'starting' }, now)).toBe('startup_timeout')
    state.working = false
  })
  it.each([null, 'status-unknown', 'turn', 'submission'])('reaps only unprotected sessions (%s)', (work) => {
    for (const old of [false, true])
      for (const tool of [false, true]) {
        state.turn = work
        state.working = tool
        expect(decideReap({ ...session, createdAt: old ? new Date(0) : session.createdAt }, now)).toBe(
          tool || work === 'turn' || work === 'submission' ? null : old ? 'max_lifetime' : 'idle_timeout',
        )
      }
    state.turn = null
    state.working = false
  })
  it.each(['pty', 'agent'] as const)('keeps %s turns through tool gaps until the turn ends', (driver) => {
    let seed = 91
    for (let i = 0; i < 100; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const active = !!(seed & 1)
      state.working = !!(seed & 2)
      const old = !!(seed & 4)
      state.turn = driver === 'pty' && active ? 'turn' : null
      const candidate = {
        ...session,
        createdAt: old ? new Date(0) : session.createdAt,
        agentInput:
          driver === 'agent'
            ? ({ liveWork: () => (active ? ('turn' as const) : null) } as ReapableSession['agentInput'])
            : undefined,
      }
      expect(decideReap(candidate, now)).toBe(active || state.working ? null : old ? 'max_lifetime' : 'idle_timeout')
    }
    state.turn = null
    state.working = false
  })
  it('defers all running-session deadlines until every tool owner releases', () => {
    let seed = 13
    for (let i = 0; i < 100; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      state.working = !!(seed & 1)
      const inflight = !!(seed & 2)
      const old = !!(seed & 4)
      const candidate = { ...session, createdAt: old ? new Date(0) : session.createdAt, isSubAgent: !!(seed & 8) }
      expect(decideReap(candidate, now, () => inflight)).toBe(
        state.working || inflight ? null : old ? 'max_lifetime' : 'idle_timeout',
      )
    }
    state.working = false
  })
})
