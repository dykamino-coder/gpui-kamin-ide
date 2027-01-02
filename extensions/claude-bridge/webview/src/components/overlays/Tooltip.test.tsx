// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConnectionStatusBadge } from '../chat-header/ConnectionStatusBadge'
import { Tooltip } from './Tooltip'

const root = document.createElement('div')
const tip = () => document.querySelector('[role=tooltip]')
const enter = (element: Element) => element.dispatchEvent(new Event('pointerenter'))
beforeEach(() => {
  vi.useFakeTimers()
  document.body.append(root)
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  vi.useRealTimers()
})

it('counts down only while hovered, aligns to the deadline and stops after reconnect', async () => {
  const badge = (nextRetryAt?: number) => act(() => render(<>
    <Tooltip />
    <ConnectionStatusBadge status={nextRetryAt ? 'connecting' : 'connected'} nextRetryAt={nextRetryAt} retryAttempt={2} />
  </>, root))
  badge(Date.now() + 4250)
  const dot = root.querySelector('[data-tooltip]')!
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(2000)
  enter(dot)
  expect(tip()?.textContent).toContain('in 3s')
  vi.advanceTimersByTime(250)
  expect(tip()?.textContent).toContain('in 2s')
  dot.dispatchEvent(new Event('pointerleave'))
  expect(vi.getTimerCount()).toBe(0)
  expect(tip()).toBeNull()
  enter(dot)
  vi.advanceTimersByTime(2000)
  expect(tip()?.textContent).toContain('now')
  expect(vi.getTimerCount()).toBe(0)
  badge(Date.now() + 9000)
  await Promise.resolve()
  expect(tip()?.textContent).toContain('in 9s')
  badge()
  await Promise.resolve()
  expect(tip()?.textContent).toBe('Connected')
  expect(vi.getTimerCount()).toBe(0)
})

it('shows text literally, ignores movement inside a button and dismisses on escape or unmount', () => {
  act(() => render(<><Tooltip /><button data-tooltip="<b>Copy</b>"><i /></button></>, root))
  const icon = root.querySelector('i')!
  enter(icon)
  expect(tip()?.textContent).toBe('<b>Copy</b>')
  expect(tip()?.children.length).toBe(0)
  icon.dispatchEvent(new Event('pointerleave'))
  expect(tip()).not.toBeNull()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(tip()).toBeNull()
  enter(icon)
  act(() => render(null, root))
  expect(tip()).toBeNull()
})

it('stands beside an element that asks for it, and above any other', () => {
  act(() => render(<><Tooltip /><button data-tooltip="Part" data-tooltip-side="right" /><i data-tooltip="Copy" /></>, root))
  for (const element of root.children) {
    element.getBoundingClientRect = () => ({ left: 10, top: 100, right: 30, bottom: 110, width: 20, height: 10 }) as DOMRect
  }
  const at = (element: Element) => {
    enter(element)
    const { left, top } = (tip() as HTMLElement).style
    element.dispatchEvent(new Event('pointerleave'))
    return [left, top]
  }
  expect(at(root.querySelector('button')!)).toEqual(['37px', '105px'])
  expect(at(root.querySelector('i')!)).toEqual(['20px', '93px'])
})

it('does not duplicate an existing native title', () => {
  act(() => render(<><Tooltip /><span title="Time" data-tooltip="Time" /></>, root))
  enter(root.querySelector('span')!)
  expect(tip()).toBeNull()
})

it('repeats the text of an element only where that text is cut, or is not shown at all', () => {
  act(() => render(<><Tooltip /><button data-tooltip="A long name" data-tooltip-cut><span>A long name</span><i /></button></>, root))
  const button = root.querySelector('button')!, text = button.querySelector('span')!
  const measure = (needs: number, has: number, drawn = true) => {
    Object.defineProperties(text, { scrollWidth: { configurable: true, value: needs }, clientWidth: { configurable: true, value: has },
      getClientRects: { configurable: true, value: () => drawn ? [{}] : [] } })
    enter(button)
    const hint = tip()?.textContent
    button.dispatchEvent(new Event('pointerleave'))
    return hint
  }
  expect(measure(80, 80)).toBeUndefined()
  expect(measure(120, 80)).toBe('A long name')
  expect(measure(0, 0, false)).toBe('A long name')
})
