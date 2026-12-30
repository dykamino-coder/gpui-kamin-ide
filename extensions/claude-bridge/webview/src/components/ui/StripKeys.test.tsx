// @vitest-environment jsdom
// Navigation must not activate pending work or swallow keys inside a nested control.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { PanelTabs } from './PanelTabs'
import { Strip } from './Strip'

const root = document.createElement('div')
beforeEach(() => { document.body.append(root) })
afterEach(() => {
  act(() => render(null, root))
  root.remove()
})
const key = (name: string, ctrlKey = false) => document.activeElement!.dispatchEvent(
  new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ctrlKey }),
)

it('keeps one tab stop, returning to the selected tab on re-entry', () => {
  const change = vi.fn()
  act(() => render(<>
    <PanelTabs label="Items" active="B" tabs={['A','B','C'].map(key => ({key, label: key}))} onChange={change} />
    <input />
  </>, root))
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role=tab]')]
  const indices = () => tabs.map(el => el.tabIndex)
  expect(indices()).toEqual([-1, 0, -1])
  tabs[1]!.focus()
  expect(key('ArrowRight')).toBe(false)
  expect(document.activeElement).toBe(tabs[2])
  expect(indices()).toEqual([-1, -1, 0])
  key('ArrowRight')
  expect(document.activeElement).toBe(tabs[0])
  expect(key('Enter')).toBe(true)
  expect(key(' ')).toBe(true)
  expect(change).not.toHaveBeenCalled()
  root.querySelector('input')!.focus()
  expect(indices()).toEqual([-1, 0, -1])
  expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
  tabs[2]!.click()
  expect(change).toHaveBeenCalledExactlyOnceWith('C')
})

it('ignores modifiers, independent buttons and unavailable choices', () => {
  const pick = vi.fn()
  act(() => render(<div role="group" onClick={pick}>
    <Strip items="button[aria-pressed]" />
    <button aria-pressed="true">Today</button>
    <button disabled aria-pressed="false">Yesterday</button>
    <button aria-pressed="false" aria-disabled="true">Week</button>
    <button aria-pressed="false">Month</button>
    <button>Close</button>
  </div>, root))
  const buttons = root.querySelectorAll('button')
  buttons[0]!.focus()
  expect(key('ArrowRight', true)).toBe(true)
  expect(document.activeElement).toBe(buttons[0])
  key('ArrowRight')
  expect(document.activeElement).toBe(buttons[3])
  key('Home')
  expect(document.activeElement).toBe(buttons[0])
  key('End')
  expect(document.activeElement).toBe(buttons[3])
  buttons[4]!.focus()
  expect(key('ArrowLeft')).toBe(true)
  expect(document.activeElement).toBe(buttons[4])
  expect(pick).not.toHaveBeenCalled()
})

it('does not navigate away from the pin inside a tab', () => {
  act(() => render(<div role="tablist">
    <Strip items="[role=tab],.plus" />
    <div role="tab" tabIndex={0} aria-selected="true"><button>Pin</button></div>
    <div role="tab" tabIndex={0} aria-selected="false">Next</div>
    <button class="plus">Add</button>
  </div>, root))
  const tabs = root.querySelectorAll<HTMLElement>('[role=tab]')
  root.querySelector('button')!.focus()
  expect(key('ArrowRight')).toBe(true)
  tabs[0]!.focus()
  expect(key('ArrowLeft')).toBe(false)
  expect(document.activeElement).toBe(tabs[1])
  expect(tabs[0]!.tabIndex).toBe(0)
})


it('skips a hidden tab and preserves the direction of the strip', async () => {
  act(() => render(<div role="tablist">
    <Strip items="[role=tab]" />
    <button role="tab" aria-selected="true" hidden>One</button>
    <button role="tab" style={{ direction: 'rtl' }}>Two</button>
    <button role="tab">Three</button>
    <button role="tab">Four</button>
  </div>, root))
  const [first, second, , last] = [...root.querySelectorAll('button')]
  expect(first!.tabIndex).toBe(-1)
  expect(second!.tabIndex).toBe(0)
  second!.focus()
  key('ArrowRight')
  expect(document.activeElement).toBe(last)
  last!.hidden = true
  await Promise.resolve()
  expect(second!.tabIndex).toBe(0)
})

it('reads one origin and both destinations before moving either plate', async () => {
  act(() => render(<div>
    <Strip items="button" />
    <section>
      <button aria-pressed="true">A</button>
      <button aria-pressed="false">B</button>
    </section>
  </div>, root))
  const strip = root.firstElementChild!
  const layer = strip.firstElementChild!
  const [pointer, value] = [...layer.querySelectorAll('i')]
  const [chosen, other] = [...root.querySelectorAll('button')]
  const origin = vi.fn(() => new DOMRect(10, 0, 150, 30))
  layer.getBoundingClientRect = origin
  chosen!.getBoundingClientRect = () => new DOMRect(20, 0, 80, 30)
  other!.getBoundingClientRect = () => new DOMRect(100, 0, 60, 30)
  const [pressed, hover] = [value!.style.width, pointer!.style.width]
  other!.dispatchEvent(new Event('pointerover', { bubbles: true }))
  expect(pointer!.style.width).not.toBe(hover)
  origin.mockClear()
  const readNext = vi.fn(() => {
    expect(value!.style.width).toBe(pressed)
    return new DOMRect(120, 0, 40, 30)
  })
  other!.getBoundingClientRect = readNext
  strip.dispatchEvent(new Event('scroll'))
  expect(origin).not.toHaveBeenCalled()
  root.querySelector('section')!.dispatchEvent(new Event('scroll'))
  expect(origin).toHaveBeenCalledOnce()
  expect(readNext).toHaveBeenCalledOnce()
  expect(value!.style.width).toBe('80px')
  expect(pointer!.style.width).toBe('40px')

  other!.getBoundingClientRect = vi.fn(() => new DOMRect(120, 0, 40, 30))
  chosen!.setAttribute('aria-pressed', 'false')
  other!.setAttribute('aria-pressed', 'true')
  await Promise.resolve()
  expect(other!.getBoundingClientRect).toHaveBeenCalledOnce()
  expect(pointer!.hasAttribute('data-lit')).toBe(false)
  expect(value!.style.width).toBe('40px')
})
