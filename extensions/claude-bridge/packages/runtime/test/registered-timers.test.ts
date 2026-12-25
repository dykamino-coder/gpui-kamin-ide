import { afterEach, expect, it, vi } from 'vitest'
import { registeredTimerCounts, registeredTimers } from '@kamin/bridge-runtime/registered-timers'

afterEach(() => vi.useRealTimers())

it('counts live timers by owner and forgets each one when it fires or is cleared', () => {
  vi.useFakeTimers()
  const before = registeredTimerCounts().total
  const a = registeredTimers('test.a')
  const b = registeredTimers('test.b')
  const fired = vi.fn()
  a.setTimeout(fired, 10, 'arg')
  const kept = a.setTimeout(() => {}, 50)
  const tick = b.setInterval(() => {}, 5)
  expect(registeredTimerCounts().byKind).toMatchObject({
    'test.a': { deadlines: 2, intervals: 0 },
    'test.b': { deadlines: 0, intervals: 1 },
  })
  vi.advanceTimersByTime(20)
  expect(fired).toHaveBeenCalledExactlyOnceWith('arg')
  expect(registeredTimerCounts().byKind['test.a']).toEqual({ deadlines: 1, intervals: 0 })
  a.clearTimeout(kept)
  b.clearInterval(tick)
  expect(registeredTimerCounts().total).toBe(before)
})
