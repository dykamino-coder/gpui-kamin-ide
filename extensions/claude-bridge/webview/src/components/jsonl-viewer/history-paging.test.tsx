// @vitest-environment jsdom
// What the chat does when the history it asked for does not come: the first
// replay (W19) and an older page (W20).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

const bridgeMock = vi.hoisted(() => {
  const statusListeners: Array<(tabId: string, status: unknown) => void> = []
  const pageListeners: Array<(tabId: string, page: unknown) => void> = []
  return {
    statusListeners,
    pageListeners,
    setLayout: vi.fn(),
    onJsonlStatus: vi.fn((fn: (tabId: string, status: unknown) => void) => {
      statusListeners.push(fn)
      return () => { statusListeners.splice(statusListeners.indexOf(fn), 1) }
    }),
    onOlderPage: vi.fn((fn: (tabId: string, page: unknown) => void) => {
      pageListeners.push(fn)
      return () => { pageListeners.splice(pageListeners.indexOf(fn), 1) }
    }),
    requestJsonlReplay: vi.fn(),
    loadOlderPage: vi.fn(),
    reportBoundTab: vi.fn(),
    closeTab: vi.fn(),
    warmSession: vi.fn(),
    reconnectTab: vi.fn(),
  }
})

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridgeMock }))

import { showSystemLines } from '../../signals/turn-steps'
import { ArchivePages } from './ArchivePages'
import { JsonlViewer } from './JsonlViewer'
import { activeTabId, tabs } from '../../signals/tabs'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { clearTabLoad } from '../../signals/tab-load'
import { boundTabId } from '../../signals/session-binding'

const TAB = 'tab-paging'
const panel = document.createElement('div')
panel.className = 'chat-panel'
const root = document.createElement('div')
panel.append(root)
document.body.append(panel)

function hostSays(status: unknown): void {
  act(() => { for (const fn of [...bridgeMock.statusListeners]) fn(TAB, status) })
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => setTimeout(() => fn(0), 16) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  vi.useFakeTimers()
  activeTabId.value = null
  boundTabId.value = null
  tabs.value = [{ id: TAB, label: 'Session', status: 'connected' } as never]
  jsonlEntriesByTab.value = new Map()
  bridgeMock.requestJsonlReplay.mockClear()
  bridgeMock.loadOlderPage.mockClear()
})

afterEach(() => {
  showSystemLines.value = false
  act(() => render(null, root))
  clearTabLoad(TAB)
  activeTabId.value = null
  boundTabId.value = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('binds cached history at DOM commit without waiting for a background frame', () => {
  activeTabId.value = TAB
  jsonlEntriesByTab.value = new Map([[TAB, [
    { type: 'user', uuid: 'cached', _pos: 1, timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: 'visible history' } },
  ] as never]])
  render(<JsonlViewer />, root)
  expect(root.textContent).toContain('visible history')
  expect(boundTabId.value).toBe(TAB)
})

it('a replay that never answers shows the failure but does not let Send act on an unseen history', () => {
  activeTabId.value = TAB
  act(() => render(<JsonlViewer />, root))
  act(() => { vi.advanceTimersByTime(21_000) })
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('History not loaded')
  expect(boundTabId.value, 'a timeout does not prove the history is empty').not.toBe(TAB)

  // Retry brings the history back; only then is the conversation shown and bound.
  act(() => (root.querySelector('[role="alert"] button') as HTMLButtonElement).click())
  expect(bridgeMock.requestJsonlReplay).toHaveBeenLastCalledWith(TAB)
  hostSays({ replayComplete: true })
  expect(boundTabId.value).toBe(TAB)
})

it('a lost older page is asked for again instead of blocking every later approach to the top', () => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500)
  jsonlEntriesByTab.value = new Map([[TAB, [
    { type: 'user', uuid: 'u1', _pos: 1000, timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: 'hello' } },
  ] as never]])
  activeTabId.value = TAB
  act(() => render(<JsonlViewer />, root))
  hostSays({ replayComplete: true })
  act(() => { vi.advanceTimersByTime(50) })
  expect(bridgeMock.loadOlderPage).toHaveBeenCalledTimes(1)
  expect(bridgeMock.loadOlderPage).toHaveBeenLastCalledWith(TAB, 1000, expect.any(Number), undefined)

  // Another view got the same cursor from the first archive, not the live page.
  act(() => { for (const fn of bridgeMock.pageListeners) fn(TAB, { beforePos: 1000, fromTs: '', toTs: 'end', records: [] }) })
  // The reply is lost. The same page is asked for again once the request expires.
  act(() => { vi.advanceTimersByTime(30_000) })
  act(() => { vi.advanceTimersByTime(50) })
  expect(bridgeMock.loadOlderPage.mock.calls.length).toBeGreaterThanOrEqual(2)
  expect(bridgeMock.loadOlderPage).toHaveBeenLastCalledWith(TAB, 1000, expect.any(Number), undefined)
})


it('anchors a newly prepended archive page once without jumping back out of a reloaded spacer', () => {
  let intersect!: (node: Element, visible: boolean) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: Array<{target: Element; isIntersecting: boolean}>) => void) {
      intersect = (target, isIntersecting) => act(() => callback([{ target, isIntersecting }]))
    }
    observe() {}
    disconnect() {}
  })
  // The first response adds a new page. A later reload changes the height
  // of a page already under the reader (e.g. text wrapped after a resize).
  let height = 300
  const reply = () => act(() => {
    for (const fn of bridgeMock.pageListeners) fn(TAB, { beforePos: 500, nextPos: 300, records: [
      { type: 'system', subtype: 'hook_response', uuid: 'archived-hook', _pos: 320, content: 'Archived hook' },
    ] })
  })
  panel.scrollTop = 0
  act(() => render(<ArchivePages tab={TAB} before={500} />, root))
  const page = root.querySelector<HTMLElement>('[data-cursor="500"]')!
  vi.spyOn(page, 'getBoundingClientRect').mockImplementation(() => ({ height }) as DOMRect)
  intersect(page, true)
  expect(bridgeMock.loadOlderPage).toHaveBeenCalledTimes(1)
  // The page is 300 px tall plus the next one-pixel fetch sentinel.
  Object.defineProperty(root.firstElementChild!, 'getBoundingClientRect', {
    value: () => ({ height: page.style.height ? parseFloat(page.style.height) : 1 + height }),
  })
  reply()
  // At zero the browser does not hold the place.
  expect(panel.scrollTop).toBe(300)
  intersect(page, false)
  panel.scrollTop = 0
  intersect(page, true)
  expect(bridgeMock.loadOlderPage).toHaveBeenCalledTimes(2)
  height = 400
  reply()
  expect(panel.scrollTop).toBe(0)
  expect(page.dataset.loaded).toBe('yes')
  expect(page.querySelector('.notice-caption')?.textContent).toContain('Archived hook')
  act(() => { showSystemLines.value = true })
  expect(page.querySelector('.service-line')?.textContent).toContain('Archived hook')
  act(() => { showSystemLines.value = false })
  expect(page.querySelector('.notice-caption')?.textContent).toContain('Archived hook')
  expect(bridgeMock.loadOlderPage).toHaveBeenCalledTimes(2)
})

function shortPanel(height: () => number, prefix: object[] = []) {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(height)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(height)
  jsonlEntriesByTab.value = new Map([[TAB, [...prefix,
    { type: 'user', uuid: 'recent', _pos: 900, timestamp: '2026-12-22T00:00:00Z', message: { role: 'user', content: 'recent' } },
  ] as never]])
  activeTabId.value = TAB
  act(() => render(<JsonlViewer />, root))
  hostSays({ replayComplete: true })
  act(() => { vi.advanceTimersByTime(60) })
}

function olderPage(page: object) {
  act(() => { for (const fn of bridgeMock.pageListeners) fn(TAB, { beforePos: 900, records: [], ...page }) })
}

it('fills a short conversation when its panel becomes visible without a scroll event', () => {
  let height = 0
  const callbacks: Array<() => void> = []
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: (entries: ResizeObserverEntry[]) => void) { callbacks.push(() => callback([])) }
    observe() {}
    disconnect() {}
  })
  shortPanel(() => height)
  expect(bridgeMock.loadOlderPage).not.toHaveBeenCalled()
  height = 1050
  act(() => { for (const notify of callbacks) notify() })
  act(() => { vi.advanceTimersByTime(50) })
  expect(bridgeMock.loadOlderPage).toHaveBeenCalledExactlyOnceWith(TAB, 900, expect.any(Number), undefined)
  olderPage({ nextPos: 0, records: [
    { type: 'user', uuid: 'previous', _pos: 0, timestamp: '2026-12-21T00:00:00Z', message: { role: 'user', content: 'earlier prompt' } },
    { type: 'system', subtype: 'hook_response', uuid: 'previous-hook', _pos: 300, content: 'Previous hook' },
    { type: 'system', subtype: 'compact_boundary', uuid: 'boundary', timestamp: '2026-12-21T01:00:00Z', _pos: 650 },
  ] })
  expect(root.textContent).toContain('earlier prompt')
  expect(root.querySelector('.notice-caption')?.textContent).toContain('Previous hook')
  act(() => { showSystemLines.value = true })
  expect(root.querySelector('.service-line')?.textContent).toContain('Previous hook')
  act(() => { showSystemLines.value = false })
  expect(root.textContent).toContain('recent')
})

it('uses the first persisted cursor past a local row after restart', () => {
  shortPanel(() => 950, [{ type: 'system', uuid: 'local', timestamp: '2026-12-21T00:00:00Z' }])
  expect(bridgeMock.loadOlderPage).toHaveBeenCalledExactlyOnceWith(TAB, 900, expect.any(Number), undefined)
})

it('retries a temporarily unavailable short history on upward input without duplicate reads', () => {
  shortPanel(() => 950)
  olderPage({ unavailable: true })
  panel.scrollTop = 0 // jsdom does not clamp scrollTop for a non-overflowing panel
  act(() => {
    for (let i = 0; i < 4; i++) panel.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }))
  })
  expect(bridgeMock.loadOlderPage).toHaveBeenCalledTimes(2)
  olderPage({ nextPos: 0 })
  act(() => { panel.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 })) })
  expect(bridgeMock.loadOlderPage).toHaveBeenCalledTimes(2)
})

it('refills after a temporary mirror miss without waiting for input or polling every frame', () => {
  shortPanel(() => 950)
  olderPage({ unavailable: true })
  act(() => { vi.advanceTimersByTime(1000) })
  expect(bridgeMock.loadOlderPage).toHaveBeenCalledTimes(1)
  act(() => { vi.advanceTimersByTime(15000) })
  act(() => { vi.advanceTimersByTime(50) })
  expect(bridgeMock.loadOlderPage).toHaveBeenCalledTimes(2)
  olderPage({ unavailable: true })
  act(() => { vi.advanceTimersByTime(60000) })
  act(() => { vi.advanceTimersByTime(50) })
  expect(bridgeMock.loadOlderPage).toHaveBeenCalledTimes(2)
})

it('asks for the next page when wheeling against the top of a tall panel without a scroll event', () => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2500)
  jsonlEntriesByTab.value = new Map([[TAB, [
    { type: 'user', uuid: 'first', _pos: 900, message: { role: 'user', content: 'visible' } },
  ] as never]])
  activeTabId.value = TAB
  act(() => render(<JsonlViewer />, root))
  hostSays({ replayComplete: true })
  act(() => { vi.advanceTimersByTime(60) })
  expect(bridgeMock.loadOlderPage).not.toHaveBeenCalled()
  panel.scrollTop = 0
  act(() => {
    panel.dispatchEvent(new WheelEvent('wheel', { deltaY: 10 }))
  })
  expect(bridgeMock.loadOlderPage).not.toHaveBeenCalled()
  act(() => {
    for (let i = 0; i < 4; i++) panel.dispatchEvent(new WheelEvent('wheel', { deltaY: -10 }))
  })
  expect(bridgeMock.loadOlderPage).toHaveBeenCalledExactlyOnceWith(TAB, 900, expect.any(Number), undefined)
})
