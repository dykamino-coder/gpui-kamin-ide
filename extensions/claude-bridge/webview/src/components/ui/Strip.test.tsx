// @vitest-environment jsdom
// Both radio-style button groups and panel tabs share the pointer track.
import { render } from 'preact'
import { expect, it } from 'vitest'
import { Strip } from './Strip'

it.each(['aria-pressed', 'aria-selected'])('moves only the hover plate until %s changes', async attr => {
  const root = document.createElement('div')
  render(<div>
    <Strip items="button" />
    <button {...{ [attr]: 'true' }}>First</button>
    <button {...{ [attr]: 'false' }}><span>Second</span></button>
  </div>, root)
  const [first, next] = [...root.querySelectorAll('button')] as [HTMLButtonElement, HTMLButtonElement]
  const [pointer, value] = [...root.querySelectorAll('i')] as [HTMLElement, HTMLElement]
  next.getBoundingClientRect = () => new DOMRect(80, 0, 120, 30)
  const enter = (node: Element) => node.dispatchEvent(new Event('pointerover', { bubbles: true }))
  enter(first)
  expect(pointer.hasAttribute('data-lit')).toBe(false)
  const start = value.style.transform
  enter(next.firstChild as Element)
  expect(pointer.hasAttribute('data-ready')).toBe(true)
  expect(pointer.hasAttribute('data-lit')).toBe(true)
  expect(pointer.style.width).toBe('120px')
  expect(value.style.transform).toBe(start)
  first.setAttribute(attr, 'false')
  next.setAttribute(attr, 'true')
  await Promise.resolve()
  expect(value.style.transform).toBe(pointer.style.transform)
  expect(pointer.hasAttribute('data-lit')).toBe(false)
  enter(first)
  expect(pointer.hasAttribute('data-lit')).toBe(true)
  first.disabled = true
  await Promise.resolve()
  expect(pointer.hasAttribute('data-lit')).toBe(false)
  render(null, root)
  first.disabled = false
  enter(first)
  expect(pointer.hasAttribute('data-lit')).toBe(false)
})
