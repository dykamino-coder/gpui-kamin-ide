// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearStreamRetry, noteStreamRetry, streamRetry } from './stream-retry'
import { copyWithFeedback } from '../lib/clipboard'
import { toasts } from './toasts'

afterEach(() => {
  vi.useRealTimers()
  streamRetry.value = new Map()
})

describe('statuses shown where the user looks, not as toasts', () => {
  it('shows a Claude retry in the activity strip of its own tab for the wait', () => {
    vi.useFakeTimers()
    noteStreamRetry('t1', { code: 429, retryAfterMs: 9000 })
    expect(streamRetry.value.get('t1')).toBe('Rate limited: Claude is retrying in ~9s…')
    expect(streamRetry.value.get('t2')).toBeUndefined()
    vi.advanceTimersByTime(8999)
    expect(streamRetry.value.has('t1')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(streamRetry.value.has('t1')).toBe(false)
  })

  it('marks the clicked control after a copy and toasts only a failure', async () => {
    vi.useFakeTimers()
    const button = document.createElement('button')
    document.body.append(button)
    button.focus()
    const write = vi.fn(async () => {})
    ;(window as unknown as { kaminBridge: unknown }).kaminBridge = { writeClipboard: write }
    const before = toasts.value.length
    await copyWithFeedback('text', 'Path copied', 1500)
    expect(write).toHaveBeenCalledWith('text')
    expect(button.dataset.copied).toBe('Path copied')
    expect(button.style.position).toBe('relative')
    expect(toasts.value.length).toBe(before)
    vi.advanceTimersByTime(1500)
    expect(button.dataset.copied).toBeUndefined()
    expect(button.style.position).toBe('')

    write.mockRejectedValueOnce(new Error('denied'))
    await copyWithFeedback('text', 'Path copied')
    expect(button.dataset.copied).toBeUndefined()
    expect(toasts.value.at(-1)).toMatchObject({ type: 'error', title: 'Copy failed' })
    button.remove()
  })
})

it('replaces an identical retry deadline and cancels timers per tab', () => {
  vi.useFakeTimers()
  noteStreamRetry('one', { code: 429 })
  vi.advanceTimersByTime(5000)
  noteStreamRetry('one', { code: 429 })
  noteStreamRetry('two', { code: 503 })
  expect(vi.getTimerCount()).toBe(2)
  vi.advanceTimersByTime(1500)
  expect(streamRetry.peek().size).toBe(2)
  clearStreamRetry('one')
  expect(vi.getTimerCount()).toBe(1)
  expect([...streamRetry.peek().keys()]).toEqual(['two'])
  vi.advanceTimersByTime(4500)
  expect(streamRetry.peek().size).toBe(0)
})
