import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pollWhileShown } from './shown-poll'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('asks only while the page is shown, and at once after a longer break', () => {
  const page = Object.assign(new EventTarget(), { hidden: false })
  const show = (hidden: boolean) => {
    page.hidden = hidden
    page.dispatchEvent(new Event('visibilitychange'))
  }
  const read = vi.fn()
  const stop = pollWhileShown(read, 1_000, page as unknown as Document)
  vi.advanceTimersByTime(2_000)
  expect(read).toHaveBeenCalledTimes(2)
  show(true)
  vi.advanceTimersByTime(300)
  show(false)
  expect(read).toHaveBeenCalledTimes(2)
  show(true)
  vi.advanceTimersByTime(60_000)
  expect(read).toHaveBeenCalledTimes(2)
  show(false)
  expect(read).toHaveBeenCalledTimes(3)
  stop()
  show(true)
  vi.advanceTimersByTime(5_000)
  show(false)
  expect(read).toHaveBeenCalledTimes(3)
})
