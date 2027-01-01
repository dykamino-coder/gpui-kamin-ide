import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { within } from '../within'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('gives what the work gives, its failure too, and keeps no timer', async () => {
  expect(await within(Promise.resolve('done'), 1000, null)).toBe('done')
  await expect(within(Promise.reject(new Error('refused')), 1000, null)).rejects.toThrow('refused')
  expect(vi.getTimerCount()).toBe(0)
})

it('gives the other answer after the time, and a later failure of the work harms nothing', async () => {
  let fail!: (error: Error) => void
  const answer = within(new Promise((_, reject) => { fail = reject }), 1000, 'late')
  await vi.advanceTimersByTimeAsync(1000)
  expect(await answer).toBe('late')
  fail(new Error('refused'))
  await vi.advanceTimersByTimeAsync(0)
})
