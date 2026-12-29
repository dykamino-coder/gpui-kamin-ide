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
const VIEW = 900
const TOTAL = 318
const HELD = 162
let rowHeight = 80
const panel = document.createElement('div')
const root = document.createElement('div')
panel.className = 'chat-panel'
panel.append(root)
document.body.append(panel)

const row = (n: number) => ({
  type: 'user', uuid: 'q' + n, _pos: n * 100, _posEnd: n * 100 + 100, timestamp: new Date(1.8e12 + n * 1000).toISOString(),
  message: { role: 'user' as const, content: 'Question ' + n },
})
const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => row(from + i))

/** The layout: a spacer has the height it is given, a row has rowHeight. */
const boxes = () => [...root.querySelectorAll<HTMLElement>('[data-window-start],[data-window-end],[data-history-index]')]
const heightOf = (el: HTMLElement) => el.dataset.historyIndex === undefined ? parseFloat(el.style.height) || 0 : rowHeight
const contentHeight = () => boxes().reduce((sum, el) => sum + heightOf(el), 0)
const topOf = (el: HTMLElement) => boxes().slice(0, boxes().indexOf(el)).reduce((sum, box) => sum + heightOf(box), -panel.scrollTop)
const visible = () => boxes().filter(el => el.dataset.historyIndex !== undefined && topOf(el) + rowHeight > 0 && topOf(el) < VIEW)
  .map(el => el.dataset.rowKey ?? el.querySelector<HTMLElement>('[data-row-key]')?.dataset.rowKey)

let resized: (() => void)[] = []
/** Frames of a page whose list tells its observers of each new height. */
function frames(count: number): void {
  for (let i = 0; i < count; i++) act(() => {
    vi.advanceTimersByTime(17)
    for (const tell of resized) tell()
  })
}
function answer(before: number, from: number): void {
  act(() => {
    for (const receive of [...bridge.listeners])
      receive(TAB, { beforePos: before * 100, nextPos: from * 100, records: rows(from, before) })
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  rowHeight = 80
  let top = 0
  Object.defineProperty(panel, 'scrollTop', {
    configurable: true,
    get: () => Math.min(top, Math.max(0, contentHeight() - VIEW)),
    set: (n: number) => { top = Math.max(0, Math.min(n, contentHeight() - VIEW)) },
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(VIEW)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => Math.max(VIEW, contentHeight()))
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const box = this.closest<HTMLElement>('[data-window-start],[data-window-end],[data-history-index]')
    const y = box && root.contains(box) ? topOf(box) : 0
    return { top: y, bottom: y + (box ? heightOf(box) : VIEW), height: box ? heightOf(box) : VIEW } as DOMRect
  })
  resized = []
  vi.stubGlobal('ResizeObserver', class {
    tell: () => void
    constructor(notify: (boxes: object[]) => void) { this.tell = () => notify([{ contentRect: { height: VIEW } }]) }
    observe() { if (!resized.includes(this.tell)) resized.push(this.tell) }
    unobserve() {}
    disconnect() { resized = resized.filter(tell => tell !== this.tell) }
  })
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
  rowHeight = height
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
