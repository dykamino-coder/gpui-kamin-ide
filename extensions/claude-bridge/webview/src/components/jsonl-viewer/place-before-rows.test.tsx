// @vitest-environment jsdom
// The reader left a chat further up than its newest rows, with which it opens.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

import { bridge, hostSays, hostSends } from './host-history.test-support'
import { root, TAB } from './paged-chat.test-support'
import { JsonlViewer } from './JsonlViewer'
import { activeTabId } from '../../signals/tabs'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'
import { restorePlaces, tabScrollMemory } from '../../signals/scroll-memory'

const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({
  type: 'user', uuid: `r${String(from + i)}`, _pos: (from + i) * 10, _posEnd: (from + i) * 10 + 10,
  message: { role: 'user', content: `line ${String(from + i)}.` },
}))
const text = () => root.textContent ?? ''

beforeEach(() => {
  restorePlaces([[TAB, { scrollTop: 5000, atBottom: false, changedAt: 1, anchor: { key: 'r500', offset: -8, span: [5000, 5480] } }]])
  activeTabId.value = TAB
  act(() => render(<JsonlViewer />, root))
  hostSays(TAB, { status: 'watching', answered: true })
  act(() => { appendJsonlEntries(TAB, rows(800, 1000) as never) })
})
afterEach(() => {
  forgetJsonlTab(TAB)
  tabScrollMemory.clear()
})

it('shows nothing until the part with his row is read, then that part', () => {
  expect(bridge.loadOlderPage).toHaveBeenCalledWith(TAB, 5480, expect.anything(), undefined)
  expect(text()).toContain('Loading conversation')
  expect(text()).not.toContain('line 999.')
  hostSends(TAB, { beforePos: 5480, nextPos: 3480, records: rows(348, 548) })
  expect(text()).toContain('line 500.')
  expect(text()).not.toContain('Loading conversation')
})

it('shows the newest rows when that part is late', () => {
  act(() => { vi.advanceTimersByTime(3_000) })
  expect(text()).toContain('line 999.')
})

it('shows the newest rows at once when his row is not in that part', () => {
  hostSends(TAB, { beforePos: 5480, nextPos: 5000, records: rows(501, 548) })
  expect(text()).toContain('line 999.')
})

it('does not cover rows that are on the screen when another window sends a place', () => {
  act(() => { vi.advanceTimersByTime(3_000) })
  bridge.loadOlderPage.mockClear()
  act(() => restorePlaces([[TAB, { scrollTop: 3000, atBottom: false, changedAt: 2, anchor: { key: 'r300', offset: -8, span: [3000, 3480] } }]]))
  expect(bridge.loadOlderPage).toHaveBeenCalled()
  expect(text()).toContain('line 999.')
})
