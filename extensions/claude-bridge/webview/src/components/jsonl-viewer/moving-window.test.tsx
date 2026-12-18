// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { useMovingWindow } from './useMovingWindow'
import { selectDrawableWindow } from './render-window'
import { tabScrollMemory } from '../../signals/scroll-memory'

const host = document.createElement('div')
host.className = 'chat-panel'
document.body.append(host)
let window: ReturnType<typeof useMovingWindow>
let rows = Array.from({ length: 100 }, (_, i) => ({ uuid: `row-${i}` }))
function View({ tab = 'moving' }: { tab?: string }) {
  window = useMovingWindow(tab, '', 0)
  const end = window.end(rows)
  const drawn = selectDrawableWindow(rows, 32, r => r, end)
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
  tabScrollMemory.clear()
  vi.restoreAllMocks()
  rows = Array.from({ length: 100 }, (_, i) => ({ uuid: `row-${i}` }))
})

it('keeps the restored window on subsequent renders when projection folds its end row', () => {
  act(() => render(<View />, host))
  act(() => { window.shift('older') })
  act(() => { window.preserve() })
  // A completed tool/steps group can replace the boundary row's key.
  rows = rows.filter(r => r.uuid !== 'row-84')
  act(() => render(<View />, host))
  const first = host.querySelector('[data-row-key]')!.getAttribute('data-row-key')
  act(() => render(<View />, host))
  expect(host.querySelector('[data-row-key]')!.getAttribute('data-row-key')).toBe(first)
  expect(host.querySelector('[data-row-key="row-99"]')).toBeNull()
})

it('uses a saved row on the initial mount instead of mounting only the latest tail', () => {
  tabScrollMemory.set('saved', { scrollTop: 100, atBottom: false, anchor: { key: 'row-20', offset: 0 } })
  act(() => render(<View tab="saved" />, host))
  expect(host.querySelector('[data-row-key="row-20"]')).not.toBeNull()
  act(() => render(<View tab="saved" />, host))
  expect(host.querySelector('[data-row-key="row-20"]')).not.toBeNull()
})
