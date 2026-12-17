import { afterEach, expect, it, vi } from 'vitest'

const proc = vi.hoisted(() => ({ readdir: vi.fn().mockResolvedValue([]), readFile: vi.fn() }))
vi.mock('fs/promises', () => proc)
import { startSystemStatsSampler } from './system-stats'

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

it('samples on demand, coalesces requests and performs no work after the dashboard leaves', async () => {
  vi.useFakeTimers()
  for (let i = 0; i < 20; i++) startSystemStatsSampler()
  await vi.advanceTimersByTimeAsync(0)
  expect(proc.readdir).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(proc.readdir).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
  for (let i = 0; i < 20; i++) startSystemStatsSampler()
  await vi.advanceTimersByTimeAsync(0)
  expect(proc.readdir).toHaveBeenCalledTimes(2)
})
