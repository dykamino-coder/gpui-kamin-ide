import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DETAIL_GRACE_MS, DetailPopover } from './detail-popover'

// Owner report 1.0.182: the details of oauth2.googleapis.com (a long proxy
// denial) closed when the pointer moved onto them, so they could not be scrolled.
let open: boolean
let within: boolean
let popover: DetailPopover
beforeEach(() => {
  vi.useFakeTimers()
  open = false
  within = false
  popover = new DetailPopover(
    (value) => {
      open = value
    },
    () => within,
  )
})
afterEach(() => vi.useRealTimers())

it('stays open while the pointer crosses from the address onto the details', () => {
  popover.enter()
  popover.leave() // left the address
  vi.advanceTimersByTime(DETAIL_GRACE_MS / 2)
  popover.enter() // reached the details within the grace
  vi.advanceTimersByTime(DETAIL_GRACE_MS * 5)
  expect(open).toBe(true)
})

it('stays open while the pointer is inside the details, e.g. while the wheel scrolls them', () => {
  popover.enter()
  within = true
  popover.leave() // a leave event fired, but the pointer still hovers the details
  vi.advanceTimersByTime(DETAIL_GRACE_MS * 5)
  expect(open).toBe(true)
})

it('closes after the grace once the pointer leaves both', () => {
  popover.enter()
  popover.leave()
  vi.advanceTimersByTime(DETAIL_GRACE_MS - 1)
  expect(open).toBe(true)
  vi.advanceTimersByTime(1)
  expect(open).toBe(false)
})

it('Escape closes at once, also when pinned', () => {
  popover.click()
  expect(open).toBe(true)
  popover.escape()
  expect(open).toBe(false)
  popover.leave()
  vi.advanceTimersByTime(DETAIL_GRACE_MS * 2)
  expect(open).toBe(false)
})

it('a click pins the details until the next click; focus leaving both closes them', () => {
  popover.click()
  popover.leave()
  vi.advanceTimersByTime(DETAIL_GRACE_MS * 2)
  expect(open).toBe(true)
  popover.blur()
  vi.advanceTimersByTime(DETAIL_GRACE_MS)
  expect(open).toBe(false)
})

it('calls the browser timers unbound, so closing the dialog does not throw', () => {
  // A browser throws "Illegal invocation" when setTimeout/clearTimeout run with
  // another `this`; the dialog's unmount then broke every later Network check.
  const strict = <T extends (...args: never[]) => unknown>(real: T) =>
    function (this: unknown, ...args: Parameters<T>) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation')
      return real(...args)
    }
  vi.stubGlobal('setTimeout', strict(globalThis.setTimeout))
  vi.stubGlobal('clearTimeout', strict(globalThis.clearTimeout))
  try {
    const own = new DetailPopover(
      () => {},
      () => false,
    )
    expect(() => {
      own.enter()
      own.leave()
      own.escape()
      own.dispose()
    }).not.toThrow()
  } finally {
    vi.unstubAllGlobals()
  }
})
