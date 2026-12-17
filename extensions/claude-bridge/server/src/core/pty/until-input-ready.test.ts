import { afterEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { inputActivity } from './input-activity'
import { untilInputReady } from './until-input-ready'

afterEach(() => vi.useRealTimers())

it('does not register a listener or deadline for an already ready session', async () => {
  vi.useFakeTimers()
  const onExit = vi.fn()
  const session = { state: 'running', pty: { onExit } } as unknown as PtySession
  await untilInputReady(session, 30_000, () => true)
  expect(onExit).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('checks only on input activity and removes the deadline and listeners on success', async () => {
  vi.useFakeTimers()
  const dispose = vi.fn()
  const session = { state: 'running', pty: { onExit: vi.fn(() => ({ dispose })) } } as unknown as PtySession
  const ready = vi.fn(() => false)
  const waiting = untilInputReady(session, 30_000, ready)
  await vi.advanceTimersByTimeAsync(29_999)
  expect(ready).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(1)
  ready.mockReturnValue(true)
  inputActivity(session)
  await waiting
  expect(ready).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
  expect(dispose).toHaveBeenCalledOnce()
  inputActivity(session)
  expect(ready).toHaveBeenCalledTimes(2)
})

it.each(['exit', 'deadline'] as const)('cleans up after %s without more readiness reads', async (reason) => {
  vi.useFakeTimers()
  let exited = () => {}
  const dispose = vi.fn()
  const session = {
    state: 'running',
    pty: {
      onExit: (fn: () => void) => {
        exited = fn
        return { dispose }
      },
    },
  } as unknown as PtySession
  const ready = vi.fn(() => false)
  const waiting = untilInputReady(session, 1000, ready)
  if (reason === 'exit') exited()
  else await vi.advanceTimersByTimeAsync(1000)
  await waiting
  inputActivity(session)
  expect(ready).toHaveBeenCalledOnce()
  expect(dispose).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
