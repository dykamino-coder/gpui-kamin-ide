import { Socket } from 'node:net'
import { ChildProcess } from 'node:child_process'
import { expect, it } from 'vitest'
import type { PtySession } from '../types/pty'
import { periodic } from '../utils/periodic-timers'
import { measuredOutput } from '../pty/chunk-stats'
import { activePtyCount, trackPty } from '../pty/active-ptys'
import { runtimeDiagnostics } from './runtime-diagnostics'
import { runtimeCounter } from '../utils/runtime-counters'

it('exposes process and per-session evidence with shared handles counted once', () => {
  let exit = () => {}
  const before = activePtyCount()
  const pty = {
    onExit: (listener: () => void) => {
      exit = listener
    },
  } as unknown as PtySession['pty']
  trackPty(pty)
  const ws = {}
  const a = { id: 'a', state: 'running', pty, ws } as PtySession
  const b = { id: 'b', state: 'running', pty, ws } as PtySession
  measuredOutput(a, () => {})('x')
  const timer = periodic('test.health', 10000, () => {})
  let retained = 7
  runtimeCounter('test.retained', () => retained)
  try {
    const health = runtimeDiagnostics([a, b], [new Socket(), new ChildProcess()])
    expect(health.memory.rss).toBeGreaterThan(0)
    expect(health.memory.arrayBuffers).toBeGreaterThanOrEqual(0)
    expect(health.memory.nativeContexts).toBeGreaterThan(0)
    expect(health.memory.detachedContexts).toBeGreaterThanOrEqual(0)
    expect(Number.isFinite(health.eventLoop.delay.p50Ms)).toBe(true)
    expect(health.structures['test.retained']).toBe(7)
    retained = 0
    expect(
      runtimeDiagnostics([{ id: 'detached', ws: null } as unknown as PtySession], []).sockets.sessionWebSockets,
    ).toBe(0)
    expect(runtimeDiagnostics([], []).structures['test.retained']).toBe(0)
    expect(Number.isFinite(health.eventLoop.delay.meanMs)).toBe(true)
    expect(health.ptys).toBe(before + 1)
    expect(health.sockets).toEqual({ sessionWebSockets: 1, processSockets: 1 })
    expect(health.children.directHandles).toBe(1)
    expect(health.timers.periodicByKind['test.health']).toBe(1)
    expect(health.sessions[0]?.chunks?.outputChunks).toBe(1)
    expect(health.sessions[1]?.chunks).toBeNull()
  } finally {
    timer.clear()
    exit()
  }
})
