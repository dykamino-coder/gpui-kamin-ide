// @vitest-environment jsdom
// A reader at the very start of a long chat reloads the page. Its newest rows come
// first and the row he was on is read from the disk: until then the chat has no
// reader at its start, although the place he left is at zero (INC-2026-0372).
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'
import { placeOnTheWay } from '../../signals/restored-places'
import { restorePlaces, save, tabScrollMemory } from '../../signals/scroll-memory'
import { activeTabId, tabs } from '../../signals/tabs'
import { JsonlViewer } from './JsonlViewer'
import { longChat, rows } from './long-chat.test-support'

type Listener = (tab: string, page: unknown) => void
const bridge = vi.hoisted(() => ({
  listeners: new Set<Listener>(),
  loadOlderPage: vi.fn(), loadSegment: vi.fn(),
  onOlderPage(fn: Listener) {
    bridge.listeners.add(fn)
    return () => { bridge.listeners.delete(fn) }
  },
  onJsonlStatus: (fn: Listener) => { bridge.status = fn; return () => {} },
  status: (() => {}) as Listener,
  setLayout() {}, reportBoundTab() {}, requestJsonlReplay() {},
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

const TAB = 'start'
const TOTAL = 318
const HELD = 162
const { root, panel, visible, frames, layOut } = longChat()

function answer(before: number, from: number): void {
  act(() => {
    for (const receive of [...bridge.listeners])
      receive(TAB, { beforePos: before * 100, nextPos: from * 100, records: rows(from, before) })
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  layOut()
})
afterEach(() => {
  act(() => render(null, root))
  save()
  activeTabId.value = null
  tabs.value = []
  forgetJsonlTab(TAB)
  tabScrollMemory.clear()
  bridge.loadOlderPage.mockClear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const left = { scrollTop: 0, atBottom: false, changedAt: 1, anchor: { key: 'q0', offset: 0, span: [0, 4800] as [number, number] } }
function reload(place: 'first' | 'after the rows' = 'first'): void {
  tabs.value = [{ id: TAB, label: 'Long chat', status: 'connected' } as never]
  activeTabId.value = TAB
  if (place === 'first') restorePlaces([[TAB, left]])
  act(() => render(<JsonlViewer />, root))
  appendJsonlEntries(TAB, rows(TOTAL - HELD, TOTAL))
  act(() => bridge.status(TAB, { replayComplete: true }))
  frames(20)
  if (place === 'first') return
  act(() => restorePlaces([[TAB, left]]))
}

// The first rows of the short ones do not fill the screen: it is at zero and at its end.
it.each([80, 30])('returns to the first message of a long chat after a reload, rows of %i px', height => {
  layOut(height)
  reload()
  const place = tabScrollMemory.get(TAB)
  expect(place?.anchor?.key).toBe('q0')
  expect(placeOnTheWay(TAB)).toBe(true)
  // What is on the screen meanwhile is the end of the chat, not a blank feed.
  expect(visible()).toContain('q' + (TOTAL - 1))
  answer(48, 0)
  frames(20)
  expect(placeOnTheWay(TAB)).toBe(false)
  expect(panel.scrollTop).toBe(0)
  expect(visible()[0]).toBe('q0')
  expect(tabScrollMemory.get(TAB)?.anchor?.key).toBe('q0')
})

it('leaves the chat at its end with the place kept when its row cannot be read', () => {
  reload()
  for (const wait of [1500, 1500]) act(() => {
    for (const receive of [...bridge.listeners]) receive(TAB, { beforePos: 4800, records: [], unavailable: true })
    vi.advanceTimersByTime(wait)
  })
  frames(20)
  expect(placeOnTheWay(TAB)).toBe(false)
  expect(visible()).toContain('q' + (TOTAL - 1))
  expect(tabScrollMemory.get(TAB)?.anchor?.key).toBe('q0')
})

it('stands at the end as soon as a place above the held rows arrives', () => {
  reload('after the rows')
  expect(placeOnTheWay(TAB)).toBe(true)
  expect(visible()).toContain('q' + (TOTAL - 1))
  answer(48, 0)
  frames(20)
  expect(visible()[0]).toBe('q0')
})
