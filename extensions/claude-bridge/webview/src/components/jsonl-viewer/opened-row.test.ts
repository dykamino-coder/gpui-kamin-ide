// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { watchOpenedRow } from './opened-row'

afterEach(() => { vi.restoreAllMocks() })

/** A chat of 1084 px at its end, 683 px of it seen; the row starts 110 px below the top. */
function chat(tag: string) {
  const host = document.createElement('div')
  const head = host.appendChild(document.createElement(tag))
  if (tag === 'button') head.setAttribute('aria-expanded', 'false')
  const size = { scrollHeight: 1084, clientHeight: 683, scrollTop: 401 }
  for (const [name, value] of Object.entries(size)) Object.defineProperty(host, name, { value, writable: true })
  head.getBoundingClientRect = () => ({ top: 110 }) as DOMRect
  head.addEventListener('click', (event) => { event.stopPropagation() })
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  return { host, head, row: watchOpenedRow(host), grow: (px: number, ms = 400) => {
    Object.assign(host, { scrollHeight: 1084 + px })
    now += ms
  } }
}

it.each(['button', 'summary'])('keeps the first line of a long row that was opened on the screen (%s)', (tag) => {
  const f = chat(tag)
  f.head.click()
  f.grow(110)
  expect(f.row.leavesView()).toBe(false)
  f.grow(14_000)
  expect(f.row.leavesView()).toBe(true)
})

it('follows the end when the text grows without a click, or long after one', () => {
  const f = chat('button')
  f.grow(14_000)
  expect(f.row.leavesView()).toBe(false)
  f.host.click()
  expect(f.row.leavesView()).toBe(false)
  f.head.click()
  f.grow(14_000, 1001)
  expect(f.row.leavesView()).toBe(false)
})
