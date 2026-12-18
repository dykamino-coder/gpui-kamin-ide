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

import { JsonlViewer } from './JsonlViewer'
import { PreparedJsonlRow } from './JsonlEntry'
import { dropRenderModelCache } from './derived-cache'
import { activeTabId, tabs } from '../../signals/tabs'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { clearTabLoad } from '../../signals/tab-load'
import { boundTabId } from '../../signals/session-binding'
import { segmentIndexByTab } from '../../signals/all-segments'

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
  dropRenderModelCache(TAB)
  segmentIndexByTab.value = new Map()
  bridgeMock.requestJsonlReplay.mockClear()
  bridgeMock.loadOlderPage.mockClear()
})

afterEach(() => {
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

it('keeps committed rows mounted without rendering them again during a history shift', () => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000)
  const rows = Array.from({ length: 24 }, (_, i) => ({
    type: 'user', uuid: `cached-${i}`, parentUuid: i ? `cached-${i - 1}` : null, _pos: i + 1,
    timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: `message ${i}` },
  }))
  jsonlEntriesByTab.value = new Map([[TAB, rows as never]])
  activeTabId.value = TAB
  act(() => render(<JsonlViewer />, root))
  act(() => { vi.advanceTimersByTime(50) })
  // Warm the cache after the tab-change effect clears the previous tab.
  act(() => render(<JsonlViewer />, root))
  const renders = vi.spyOn(PreparedJsonlRow.prototype, 'render')
  const oldNodes = new Set(root.querySelectorAll('[data-row-key]'))
  panel.scrollTop = 0
  act(() => { panel.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 })) })
  const nodes = [...root.querySelectorAll('[data-row-key]')]
  expect(nodes.filter(node => oldNodes.has(node))).toHaveLength(14)
  expect(renders, 'only the two newly exposed rows need rendering').toHaveBeenCalledTimes(2)
})

it.each([true, false])('refreshes a stream stub with __streaming=%s', streaming => {
  const entry = {
    type: 'assistant', uuid: 'mutable', _pos: 1, __streaming: streaming,
    timestamp: '2026-12-01T00:00:00Z', message: { id: 'stream', role: 'assistant', content: [{ type: 'text', text: 'before update' }] },
  }
  jsonlEntriesByTab.value = new Map([[TAB, [entry] as never]])
  activeTabId.value = TAB
  act(() => render(<JsonlViewer />, root))
  act(() => { vi.advanceTimersByTime(50) })
  act(() => render(<JsonlViewer />, root))
  // The stream flush publishes a cloned stub without a structural change.
  act(() => {
    jsonlEntriesByTab.value = new Map([[TAB, [{
      ...entry, message: { ...entry.message, content: [{ type: 'text', text: 'after update' }] },
    }] as never]])
  })
  expect(root.textContent).toContain('after update')
  expect(root.textContent).not.toContain('before update')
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

it('pages only the current conversation when the authoritative index includes older segments', () => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500)
  const fromTs = '2026-12-01T00:00:00Z'
  segmentIndexByTab.value = new Map([[TAB, { boundaries: [{ ts: fromTs }], counts: [2000, 100] } as never]])
  jsonlEntriesByTab.value = new Map([[TAB, [
    { type: 'user', uuid: 'latest', _pos: 1000, timestamp: fromTs, message: { role: 'user', content: 'latest' } },
  ] as never]])
  activeTabId.value = TAB
  act(() => render(<JsonlViewer />, root))
  hostSays({ replayComplete: true })
  act(() => { vi.advanceTimersByTime(50) })
  expect(bridgeMock.loadOlderPage).toHaveBeenLastCalledWith(TAB, 1000, expect.any(Number), { fromTs, toTs: '' })
})
