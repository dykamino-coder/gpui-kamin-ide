// @vitest-environment jsdom
import { createRef, render, type RefObject } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DropdownMenu } from './DropdownMenu'

// jsdom has no layout: the trigger sits 300px from the top, the menu reports
// whatever height the test gives it (capped by its max-height like a browser).
let menuHeight = 0
let observed: Array<() => void> = []
const box = (top: number, height: number, left = 200, width = 280) =>
  ({ top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect

let container: HTMLDivElement
const realRect = HTMLElement.prototype.getBoundingClientRect
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  observed = []
  vi.stubGlobal('ResizeObserver', class {
    constructor(private cb: () => void) {}
    observe(): void { observed.push(this.cb) }
    disconnect(): void { observed = observed.filter(cb => cb !== this.cb) }
  })
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.dataset.anchor) return box(300, 30)
    if (this.classList.contains('perm-menu')) return box(0, Math.min(menuHeight, parseFloat(this.style.maxHeight || 'Infinity')))
    return realRect.call(this)
  }
})
afterEach(() => {
  act(() => { render(null, container) })
  container.remove()
  vi.unstubAllGlobals()
  HTMLElement.prototype.getBoundingClientRect = realRect
})

const anchor = createRef<HTMLElement>()
function mount(open: boolean, placement?: 'above' | 'auto'): void {
  act(() => {
    render(
      <div ref={anchor as never} data-anchor="1">
        <DropdownMenu anchorRef={anchor as RefObject<HTMLElement>} open={open} align="left" placement={placement}><div>items</div></DropdownMenu>
      </div>,
      container,
    )
  })
}

function menu(): HTMLElement { return container.querySelector('.perm-menu') as HTMLElement }

it('re-places the open menu when its content grows and caps it to the room above the trigger', () => {
  menuHeight = 120
  mount(true)
  expect(menu().style.maxHeight).toBe('292px')
  expect(menu().style.top).toBe(`${300 - 120 - 4}px`)

  // The GPT catalog arrives: the list grows past the room above the trigger.
  menuHeight = 640
  act(() => { for (const cb of observed) cb() })
  expect(menu().style.top).toBe('4px')
  expect(menu().style.maxHeight).toBe('292px')

  // A window resize re-places it too.
  menuHeight = 200
  act(() => { window.dispatchEvent(new Event('resize')) })
  expect(menu().style.top).toBe(`${300 - 200 - 4}px`)
})

it('lets forms use the roomier side and flips when the viewport shrinks', () => {
  menuHeight = 820
  vi.stubGlobal('innerHeight', 768)
  mount(true, 'auto')
  expect(menu().style.top).toBe('334px')
  expect(menu().style.maxHeight).toBe('430px')
  vi.stubGlobal('innerHeight', 450)
  act(() => { window.dispatchEvent(new Event('resize')) })
  expect(menu().style.top).toBe('4px')
  expect(menu().style.maxHeight).toBe('292px')
})

it('stops observing once the menu closes', () => {
  menuHeight = 100
  mount(true)
  expect(observed.length).toBe(1)
  mount(false)
  expect(observed.length).toBe(0)
})
it('keeps the first item below the native chat head when the composer menu scrolls', () => {
  const header = document.createElement('div')
  header.className = 'chat-header'
  const column = document.createElement('div')
  column.append(header, container)
  container.className = 'input-bar'
  header.getBoundingClientRect = () => box(0, 56)
  menuHeight = 640
  mount(true)
  expect(menu().style.top).toBe('60px')
  expect(menu().style.maxHeight).toBe('236px')
  header.getBoundingClientRect = () => box(0, 112)
  act(() => { for (const cb of observed) cb() })
  expect(menu().style.top).toBe('116px')
  expect(menu().style.maxHeight).toBe('180px')
  mount(false)
  expect(observed.length).toBe(0)
})

it('leaves the label and help exposed and tracks the field while the form scrolls', () => {
  menuHeight = 120
  vi.stubGlobal('innerHeight', 800)
  const ref = createRef<HTMLDivElement>()
  act(() => render(
    <div data-field="" ref={ref}>
      <div ref={anchor as RefObject<HTMLDivElement>} data-anchor="field">
        <DropdownMenu anchorRef={anchor} placement="auto" open>Choose</DropdownMenu>
      </div>
    </div>, container))
  const field = ref.current!
  let top = 280
  field.getBoundingClientRect = () => box(top, 80)
  act(() => { for (const cb of observed) cb() })
  expect(menu().style.top).toBe('364px')
  expect(menu().style.getPropertyValue('--menu-anchor')).toBe('280px')
  top -= 20
  field.dispatchEvent(new Event('scroll'))
  expect(menu().style.top).toBe('344px')
  field.getBoundingClientRect = () => box(0, 800)
  field.dispatchEvent(new Event('scroll'))
  expect(menu().style.top).toBe('334px')
})
