import { afterEach, expect, it, vi } from 'vitest'
import { performance } from 'node:perf_hooks'
import type { PtySession } from '../types/pty'
import { disposePtyWork, registerPtyWork } from '../pty/pty-work'
import { runtimeDiagnostics } from './runtime-diagnostics'
import { logRuntimeResources } from './runtime-resource-log'

afterEach(() => vi.useRealTimers())

it('reports event-loop deltas from the previous health read', () => {
  const sample = { utilization: 0.25, active: 10, idle: 30 }
  const next = { utilization: 0.5, active: 30, idle: 30 }
  const delta = { utilization: 1, active: 20, idle: 0 }
  const read = vi.spyOn(performance, 'eventLoopUtilization')
  read.mockReturnValueOnce(sample).mockReturnValueOnce(sample).mockReturnValueOnce(next).mockReturnValueOnce(delta)
  try {
    runtimeDiagnostics([], [])
    expect(runtimeDiagnostics([], []).eventLoop.interval).toEqual({ utilization: 1, activeMs: 20, idleMs: 0 })
    expect(read).toHaveBeenLastCalledWith(next, sample)
  } finally {
    read.mockRestore()
  }
})

it('writes a resource snapshot without session identities or private output', () => {
  const write = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    const runtime = runtimeDiagnostics(
      [
        {
          id: 'secret-token-and-path',
          cwd: 'private-user-path',
          outputBuffer: ['private-output'],
          outputBufferBytes: 14,
        } as unknown as PtySession,
      ],
      [],
    )
    logRuntimeResources(runtime)
    const payload = String(write.mock.calls[0]?.[1])
    expect(JSON.parse(payload)).toMatchObject({
      sessionCounts: { total: 1, running: 0 },
      sessions: [{ index: 0, buffers: { outputUtf16Bytes: 28 } }],
    })
    expect(payload).not.toMatch(/secret-token|private-user|private-output/)
    expect(payload).not.toContain('"id"')
  } finally {
    write.mockRestore()
  }
})

it('reports owned work and buffer sizes without reading retained output', () => {
  const listeners = new Set<() => void>()
  const session = {
    id: 'private-token',
    state: 'running',
    outputBuffer: {
      length: 3,
      join: () => {
        throw new Error('must not copy output')
      },
    },
    outputBufferBytes: 20,
    ws: { bufferedAmount: 41 },
    pty: {
      onExit: (f: () => void) => {
        listeners.add(f)
        return { dispose: () => listeners.delete(f) }
      },
    },
  } as unknown as PtySession
  const unregister = registerPtyWork(session, 'test.resource', () => {})
  try {
    const sample = runtimeDiagnostics([session], [])
    expect(sample).toMatchObject({ sessionCounts: { total: 1, running: 1 } })
    expect(sample.sessions[0]).toMatchObject({
      buffers: { outputLines: 3, outputUtf16Bytes: 40, webSocketQueuedBytes: 41 },
      work: { kinds: { 'test.resource': 1 }, exitListeners: 1 },
    })
    unregister()
    expect(runtimeDiagnostics([session], []).sessions[0]?.work).toEqual({ kinds: {}, exitListeners: 0 })
    expect(listeners.size).toBe(0)
  } finally {
    disposePtyWork(session.pty)
  }
})

it('keeps owned listeners and deadlines flat across repeated session lifetimes', () => {
  vi.useFakeTimers()
  for (let round = 0; round < 6; round++) {
    const sessions: PtySession[] = []
    const exits: Set<() => void>[] = []
    let stopped = 0
    for (let i = 0; i < 50; i++) {
      const callbacks = new Set<() => void>()
      const session = {
        id: `${round}-${i}`,
        pty: {
          onExit: (f: () => void) => {
            callbacks.add(f)
            return { dispose: () => callbacks.delete(f) }
          },
        },
      } as unknown as PtySession
      for (const kind of ['startup', 'resume', 'input']) {
        const timer = setTimeout(() => {}, 10000)
        registerPtyWork(session, kind, () => {
          clearTimeout(timer)
          stopped++
        })
      }
      sessions.push(session)
      exits.push(callbacks)
    }
    expect(runtimeDiagnostics(sessions, []).sessions.every((s) => s.work.exitListeners === 1)).toBe(true)
    sessions.forEach((s, i) => (i % 2 ? disposePtyWork(s.pty) : [...exits[i]!].forEach((f) => f())))
    expect(stopped).toBe(150)
    expect(exits.reduce((n, s) => n + s.size, 0)).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(
      runtimeDiagnostics(sessions, []).sessions.every(
        (s) => s.work.exitListeners === 0 && Object.keys(s.work.kinds).length === 0,
      ),
    ).toBe(true)
  }
})
