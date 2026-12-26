// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { JsonlTimestamp, formatRelativeStamp } from './JsonlTimestamp'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-20T10:00:00Z'))
})
afterEach(() => vi.useRealTimers())

it('labels an age relative to the given clock', () => {
  const now = Date.parse('2026-11-20T10:00:00Z')
  expect(formatRelativeStamp('2026-11-20T09:59:30Z', now).short).toBe('just now')
  expect(formatRelativeStamp('2026-11-20T09:57:00Z', now).short).toBe('3m ago')
  expect(formatRelativeStamp('2026-11-20T08:00:00Z', now).short).toBe('2h ago')
  expect(formatRelativeStamp('not a time', now).short).toBe('')
})

it('ages a label that its row never renders again', async () => {
  const host = document.createElement('div')
  await act(() => render(<JsonlTimestamp timestamp="2026-11-20T10:00:00Z" />, host))
  expect(host.textContent).toBe('just now')
  // Two hours pass with no new render of the row (an answer nobody touched).
  await act(() => { vi.advanceTimersByTime(2 * 3600_000) })
  expect(host.textContent).toBe('2h ago')
  render(null, host)
})

it('uses one timer for mounted labels and stops it after the last unmount', () => {
  const first = document.createElement('div')
  const second = document.createElement('div')
  const start = vi.spyOn(globalThis, 'setInterval')
  const stop = vi.spyOn(globalThis, 'clearInterval')
  try {
    act(() => render(<JsonlTimestamp timestamp="2026-11-20T10:00:00Z" />, first))
    act(() => render(<JsonlTimestamp timestamp="2026-11-20T10:00:15Z" />, second))
    expect(start).toHaveBeenCalledTimes(1)
    act(() => render(null, first))
    expect(stop).not.toHaveBeenCalled()
    act(() => render(null, second))
    expect(stop).toHaveBeenCalledWith(start.mock.results[0]!.value)
    act(() => render(<JsonlTimestamp timestamp="2026-11-20T10:01:00Z" />, first))
    expect(start).toHaveBeenCalledTimes(2)
  } finally {
    act(() => render(null, first))
    act(() => render(null, second))
    start.mockRestore()
    stop.mockRestore()
  }
})

it.each(['2026-10-31T23:30:00Z', '2026-01-04T00:05:09Z', '2025-05-07T12:00:00Z', '2025-09-05T11:59:59Z'])('preserves local dates and tooltips across the one-week boundary, in English: %s', (stamp) => {
  const d = new Date(stamp)
  const week = 7 * 86400_000
  const full = d.toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'medium' })
  expect(formatRelativeStamp(stamp, +d + week - 1)).toEqual({ short: '6d ago', full })
  expect(formatRelativeStamp(stamp, +d + week)).toEqual({
    short: d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }), full,
  })
})

it('labels a message without a formatter of the locale', () => {
  const made = vi.spyOn(Intl, 'DateTimeFormat')
  try {
    expect(formatRelativeStamp('2026-10-31T23:30:00Z', Date.parse('2026-12-01T00:00:00Z')).full).toMatch(/^\w+day, \w+ \d+, 2026 at /)
    expect(made).not.toHaveBeenCalled()
  } finally {
    made.mockRestore()
  }
})
