// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { watchOpenedRow } from './opened-row'

/** A chat of 1084 px at its end, 683 px of it seen; the row starts 110 px below the top. */
function chat(tag: 'button' | 'summary') {
  const host = document.createElement('div')
  const head = host.appendChild(document.createElement('details')).appendChild(document.createElement(tag))
  if (tag === 'button') head.setAttribute('aria-expanded', 'false')
  const size = { scrollHeight: 1084, clientHeight: 683, scrollTop: 401 }
  for (const [name, value] of Object.entries(size)) Object.defineProperty(host, name, { value, writable: true })
  head.getBoundingClientRect = () => ({ top: 110 }) as DOMRect
  // The row's button stops the click, and draws the row later.
  head.addEventListener('click', (event) => { event.stopPropagation(); event.preventDefault() })
  const show = (open: boolean) => {
    if (tag === 'button') head.setAttribute('aria-expanded', String(open))
    else (head.parentElement as HTMLDetailsElement).open = open
  }
  return { host, head, show, row: watchOpenedRow(host), grow: (px: number) => { Object.assign(host, { scrollHeight: 1084 + px }) } }
}

it.each(['button', 'summary'] as const)('keeps the first line of a long row that was opened on the screen (%s)', (tag) => {
  const f = chat(tag)
  f.head.click()
  f.grow(200) // an answer goes on while the row is drawn
  expect(f.row.leavesView()).toBe(false)
  f.show(true)
  f.grow(14_000)
  expect(f.row.leavesView()).toBe(true)
  // The reader is back at the end: what is written next is followed again.
  expect(f.row.leavesView()).toBe(false)
})

it('follows the end past a short row, a row that is closed and text that grows by itself', () => {
  const f = chat('button')
  f.grow(14_000)
  expect(f.row.leavesView()).toBe(false)
  f.head.click()
  f.show(true)
  f.grow(110)
  expect(f.row.leavesView()).toBe(false)
  f.head.click()
  f.show(false)
  f.grow(14_000)
  expect(f.row.leavesView()).toBe(false)
})
