// @vitest-environment jsdom
// Geometry of the real two-level menu when a long engine notice widens it.
import { createRef, render } from 'preact'
import { useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { DropdownMenu } from './DropdownMenu'
import { SubmenuRow } from './SubmenuRow'
import { submenuLeft } from './SubmenuPanel'

const pick = vi.fn()
const anchor = createRef<HTMLButtonElement>()

function Menu() {
  const [expanded, setExpanded] = useState(false)
  return <>
    <button ref={anchor}>Model</button>
    <DropdownMenu open anchorRef={anchor}>
      <SubmenuRow id="claude" name="Claude" icon={<i />} current="Sonnet"
        expanded={expanded} onExpand={() => setExpanded(true)} onToggle={() => setExpanded(!expanded)}>
        <button onClick={pick}>Opus</button>
      </SubmenuRow>
    </DropdownMenu>
  </>
}

afterEach(() => {
  act(() => render(null, document.body))
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  pick.mockClear()
})

it('never returns a position over the parent, including after an edge clamp', () => {
  for (const width of [270, 336, 398, 460]) {
    for (let left = 4; left + width <= 656; left++) {
      const x = submenuLeft(left, width, 660)
      if (x !== null) {
        expect(x >= left + width || x + 320 <= left).toBe(true)
        expect(x >= 4 && x + 320 <= 656).toBe(true)
      } else {
        expect(Math.max(left - 4, 656 - left - width)).toBeLessThan(320)
      }
    }
  }
})

it('the first click at 660px opens Claude without choosing Opus, then follows resize', () => {
  vi.stubGlobal('innerWidth', 660)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(80, 320, this === anchor.current ? 45 : 398, 100)
  })
  act(() => render(<Menu />, document.body))
  const row = document.querySelector<HTMLElement>('[data-menu-row]')!
  const panel = row.nextElementSibling as HTMLElement
  const hover = () => act(() => { row.dispatchEvent(new MouseEvent('mouseenter')) })
  hover()
  expect(panel.hidden).toBe(true)
  act(() => row.click())
  expect(panel.hidden).toBe(false)
  expect(panel.classList.contains('perm-menu')).toBe(false)
  expect(pick).not.toHaveBeenCalled()
  act(() => row.click())
  expect(panel.hidden).toBe(true)
  vi.stubGlobal('innerWidth', 1000)
  act(() => { window.dispatchEvent(new Event('resize')) })
  hover()
  expect(panel.style.width).toBe('320px')
  expect(panel.style.left).toBe('478px')
  act(() => row.click())
  expect(panel.hidden).toBe(false)
  expect(pick).not.toHaveBeenCalled()
  act(() => panel.querySelector('button')!.click())
  expect(pick).toHaveBeenCalledOnce()
})
