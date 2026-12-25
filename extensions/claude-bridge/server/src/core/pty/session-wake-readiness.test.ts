import { afterEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { untilInputReady } from './until-input-ready'

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

it.each(['deadline', 'exit', 'cancel'] as const)('a wake cannot claim readiness on %s', async (reason) => {
  vi.useFakeTimers()
  let exit!: () => void
  const dispose = vi.fn()
  const session = {
    state: 'running',
    pty: {
      onExit: (fn: () => void) => {
        exit = fn
        return { dispose }
      },
    },
  } as unknown as PtySession
  const controller = new AbortController()
  let result: unknown
  const waiting = untilInputReady(session, 1000, () => false, { requireReady: true, signal: controller.signal }).then(
    () => {
      result = 'unexpected readiness'
    },
    (error) => {
      result = error
    },
  )
  if (reason === 'deadline') await vi.advanceTimersByTimeAsync(1000)
  else if (reason === 'exit') exit()
  else controller.abort()
  await Promise.resolve()
  try {
    expect(result).toBeInstanceOf(Error)
  } finally {
    await vi.advanceTimersByTimeAsync(1000)
    await waiting
  }
  expect(dispose).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('disposes an exit subscription even if the engine exits during subscription', async () => {
  vi.useFakeTimers()
  const dispose = vi.fn()
  const session = {
    state: 'running',
    pty: {
      onExit: (fn: () => void) => {
        fn()
        return { dispose }
      },
    },
  } as unknown as PtySession
  await expect(untilInputReady(session, 1000, () => false, { requireReady: true })).rejects.toThrow(/exited/)
  expect(dispose).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
