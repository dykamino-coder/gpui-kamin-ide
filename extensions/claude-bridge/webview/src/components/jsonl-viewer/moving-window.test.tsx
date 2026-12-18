// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { MAX_DRAWN_ROWS, useMovingWindow } from './useMovingWindow'
import { tabScrollMemory } from '../../signals/scroll-memory'

const host = document.createElement('div')
host.className = 'chat-panel'
document.body.append(host)
let window: ReturnType<typeof useMovingWindow>
let rows = Array.from({ length: 100 }, (_, i) => ({ uuid: `row-${i}` }))
function View({ tab = 'moving' }: { tab?: string }) {
  window = useMovingWindow(tab, '', 0)
  const end = window.end(rows)
  const drawn = window.select(rows, r => r, end)
  window.record(rows, drawn, end)
  return <div ref={window.container}>{drawn.drawn.map(r => <div data-row-key={r.value.uuid} key={r.value.uuid} />)}</div>
}
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const index = Array.from(host.querySelectorAll('[data-row-key]')).indexOf(this)
    const top = Math.max(0, index) * 20
    return { top, bottom: top + 20 } as DOMRect
  })
})
afterEach(() => {
  act(() => render(null, host))
  host.scrollTop = 0
  tabScrollMemory.clear()
  vi.restoreAllMocks()
  rows = Array.from({ length: 100 }, (_, i) => ({ uuid: `row-${i}` }))
})

it('keeps the restored window on subsequent renders when projection folds its end row', () => {
  act(() => render(<View />, host))
  act(() => { window.shift('older') })
  act(() => { window.preserve() })
  // A completed tool/steps group can replace the boundary row's key.
  const boundary = host.querySelector('[data-row-key]:last-child')!.getAttribute('data-row-key')
  rows = rows.filter(r => r.uuid !== boundary)
  act(() => render(<View />, host))
  const first = host.querySelector('[data-row-key]')!.getAttribute('data-row-key')
  act(() => render(<View />, host))
  expect(host.querySelector('[data-row-key]')!.getAttribute('data-row-key')).toBe(first)
  expect(host.querySelector('[data-row-key="row-99"]')).toBeNull()
})

it('limits a layout batch and retains the overlapping DOM when paging', () => {
  act(() => render(<View />, host))
  const original = Array.from(host.querySelectorAll('[data-row-key]'))
  expect(original.length).toBeLessThanOrEqual(16)
  act(() => { window.shift('older') })
  const retained = original.filter(node => node.isConnected)
  // Rich messages can each mount hundreds of nodes. Replace at most two per
  // shift, even though the window retains enough rows to cover the viewport.
  expect(retained.length).toBeGreaterThanOrEqual(MAX_DRAWN_ROWS - 2)
  expect(host.querySelectorAll('[data-row-key]').length).toBeLessThanOrEqual(16)
  act(() => { window.shift('newer') })
  expect(retained.every(node => node.isConnected)).toBe(true)
  expect(host.querySelector('[data-row-key="row-99"]')).not.toBeNull()
  rows = [...rows, { uuid: 'row-100' }]
  act(() => render(<View />, host))
  expect(host.querySelector('[data-row-key="row-100"]')).not.toBeNull()
})

it('uses a saved row on the initial mount instead of mounting only the latest tail', () => {
  tabScrollMemory.set('saved', { scrollTop: 100, atBottom: false, anchor: { key: 'row-20', offset: 0 } })
  act(() => render(<View tab="saved" />, host))
  expect(host.querySelector('[data-row-key="row-20"]')).not.toBeNull()
  act(() => render(<View tab="saved" />, host))
  expect(host.querySelector('[data-row-key="row-20"]')).not.toBeNull()
})

it('bounds tall rows by viewport height while retaining the visible anchor and paging both ways', () => {
  vi.spyOn(host, 'clientHeight', 'get').mockReturnValue(400)
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this === host) return { top: 0, bottom: 400 } as DOMRect
    const index = Array.from(host.querySelectorAll('[data-row-key]')).indexOf(this)
    const top = Math.max(0, index) * 600 - host.scrollTop
    return { top, bottom: top + 600 } as DOMRect
  })
  act(() => render(<View />, host))
  const original = Array.from(host.querySelectorAll('[data-row-key]'))
  host.scrollTop = original.length * 600 - 400
  act(() => { window.preserve(); render(<View />, host) })
  expect(host.querySelectorAll('[data-row-key]')).toHaveLength(2)
  expect(original.at(-1)?.isConnected).toBe(true)
  expect(original.at(-1)?.getBoundingClientRect().top).toBe(-200)
  act(() => { window.shift('older') })
  expect(host.querySelector('[data-row-key="row-97"]')).not.toBeNull()
  expect(host.querySelectorAll('[data-row-key]').length).toBeLessThanOrEqual(3)
  act(() => { window.shift('newer') })
  expect(host.querySelector('[data-row-key="row-99"]')).not.toBeNull()
})
