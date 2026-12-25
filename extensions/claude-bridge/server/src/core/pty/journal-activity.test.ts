import { afterEach, expect, it, vi } from 'vitest'
import { JournalActivity } from './journal-activity'

afterEach(() => vi.useRealTimers())

it('does no idle reads, serializes owed events and clears its only deadline', async () => {
  vi.useFakeTimers()
  let finish!: (deadline: number | undefined) => void
  const read = vi.fn(
    () =>
      new Promise<number | undefined>((resolve) => {
        finish = resolve
      }),
  )
  const activity = new JournalActivity(read)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(read).toHaveBeenCalledTimes(0)
  const first = activity.signal()
  await activity.signal()
  await activity.signal()
  expect(read).toHaveBeenCalledTimes(1)
  finish(Date.now() + 1000)
  await Promise.resolve()
  expect(read).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
  finish(Date.now() + 1000)
  await first
  expect(vi.getTimerCount()).toBe(1)
  activity.close()
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(60_000)
  await activity.signal()
  expect(read).toHaveBeenCalledTimes(2)
})

it('does not re-arm a deadline after an in-flight read finishes on a closed session', async () => {
  vi.useFakeTimers()
  let finish!: (deadline: number) => void
  const activity = new JournalActivity(
    () =>
      new Promise<number>((resolve) => {
        finish = resolve
      }),
  )
  const running = activity.signal()
  activity.close()
  finish(Date.now() + 1000)
  await running
  expect(vi.getTimerCount()).toBe(0)
})
