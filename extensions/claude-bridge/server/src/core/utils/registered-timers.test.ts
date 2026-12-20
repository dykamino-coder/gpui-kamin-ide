import { afterEach, expect, it, vi } from 'vitest'
import { registeredTimers, registeredTimerCounts } from './registered-timers'

afterEach(() => vi.useRealTimers())

it('counts deadlines and intervals by owner; expiry, cancellation and repeated clear release them', () => {
  vi.useFakeTimers()
  const before = registeredTimerCounts().total
  const timers = registeredTimers('test.registry')
  const callback = vi.fn()
  const one = timers.setTimeout(callback, 20, 'a', 2)
  const interval = timers.setInterval(callback, 10, 'b')
  const cancelled = timers.setTimeout(callback, 100)
  timers.clearTimeout(cancelled)
  timers.clearTimeout(cancelled)
  expect(registeredTimerCounts().byKind['test.registry']).toEqual({ deadlines: 1, intervals: 1 })
  vi.advanceTimersByTime(20)
  expect(callback).toHaveBeenCalledWith('a', 2)
  expect(callback).toHaveBeenCalledTimes(3)
  expect(registeredTimerCounts().byKind['test.registry']).toEqual({ deadlines: 0, intervals: 1 })
  timers.clearTimeout(one)
  timers.clearInterval(interval)
  expect(registeredTimerCounts().total).toBe(before)
})

it('supports native ref/unref and refresh without adding another timer', () => {
  vi.useFakeTimers()
  const timers = registeredTimers('test.refresh')
  const callback = vi.fn()
  const one = timers.setTimeout(callback, 20)
  one.unref()
  vi.advanceTimersByTime(10)
  one.refresh()
  vi.advanceTimersByTime(10)
  expect(callback).not.toHaveBeenCalled()
  vi.advanceTimersByTime(10)
  expect(callback).toHaveBeenCalledOnce()
  expect(registeredTimerCounts().byKind['test.refresh']).toBeUndefined()
})
