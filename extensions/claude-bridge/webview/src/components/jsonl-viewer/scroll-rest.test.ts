// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { insertAtRest, markScroll } from './scroll-rest'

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

it('does not wait when the reader is about to run out of rows', () => {
  const host = chat(1000)
  const insert = vi.fn()
  markScroll(host)
  insertAtRest(host, insert)
  wheel(host, 310)
  expect(insert).not.toHaveBeenCalled()
  wheel(host, 300)
  expect(insert).toHaveBeenCalledOnce()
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
