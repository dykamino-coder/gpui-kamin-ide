// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { insertAtRest, markScroll, shortAbove } from './scroll-rest'

function chat(scrollTop: number): HTMLElement {
  const host = document.createElement('div')
  host.className = 'chat-panel'
  Object.defineProperty(host, 'clientHeight', { value: 600 })
  host.scrollTop = scrollTop
  return host
}

function wheel(host: HTMLElement, top: number): void {
  host.scrollTop = top
  markScroll(host)
  host.dispatchEvent(new Event('scroll'))
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }) })
afterEach(() => { vi.useRealTimers() })

it('inserts at once while the chat stands still', () => {
  const insert = vi.fn()
  insertAtRest(chat(900), insert)
  insertAtRest(null, insert)
  expect(insert).toHaveBeenCalledTimes(2)
})

it('waits for the end of the wheel step, counted from its last movement', () => {
  const host = chat(1000)
  const insert = vi.fn()
  markScroll(host)
  insertAtRest(host, insert)
  for (const top of [960, 900, 850]) {
    vi.advanceTimersByTime(100)
    wheel(host, top)
  }
  expect(insert).not.toHaveBeenCalled()
  vi.advanceTimersByTime(119)
  expect(insert).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(insert).toHaveBeenCalledOnce()
  wheel(host, 700)
  vi.advanceTimersByTime(500)
  expect(insert).toHaveBeenCalledOnce()
})

it('does not wait when the reader has reached the first drawn row', () => {
  const host = chat(1000)
  const insert = vi.fn()
  markScroll(host)
  insertAtRest(host, insert)
  wheel(host, 101)
  expect(insert).not.toHaveBeenCalled()
  wheel(host, 100)
  expect(insert).toHaveBeenCalledOnce()
})

it('gives a run of wheel steps its rows a screen ahead', () => {
  const host = chat(2000)
  const insert = vi.fn()
  markScroll(host)
  insertAtRest(host, insert)
  for (const top of [1800, 1600, 1500, 1400, 1200, 1000, 700]) {
    vi.advanceTimersByTime(80)
    wheel(host, top)
  }
  expect(insert).not.toHaveBeenCalled()
  vi.advanceTimersByTime(80)
  wheel(host, 600)
  expect(insert).toHaveBeenCalledOnce()
})

it('asks for more until two screens are drawn above the reader', () => {
  expect([0, 1199, 1200].map((top) => shortAbove(chat(top)))).toEqual([true, true, false])
  expect(shortAbove(null)).toBe(false)
})

it('can be given up', () => {
  const host = chat(1000)
  const insert = vi.fn()
  markScroll(host)
  insertAtRest(host, insert)()
  wheel(host, 100)
  vi.advanceTimersByTime(500)
  expect(insert).not.toHaveBeenCalled()
})
