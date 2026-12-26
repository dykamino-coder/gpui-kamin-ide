// @vitest-environment jsdom
// A chat whose last rows draw nothing: the ones above them are still to be read.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

const host = vi.hoisted(() => ({
  status: (_tab: string, _status: unknown): void => {},
  page: (_tab: string, _page: unknown): void => {},
  loadOlderPage: vi.fn(),
  requestJsonlReplay: vi.fn(),
}))
vi.mock('../../hooks/useBridge', () => {
  const bridge = {
    onJsonlStatus: (listener: typeof host.status) => { host.status = listener; return () => {} },
    onOlderPage: (listener: typeof host.page) => { host.page = listener; return () => {} },
    loadOlderPage: host.loadOlderPage, requestJsonlReplay: host.requestJsonlReplay,
    setLayout() {}, reportBoundTab() {},
  }
  return { useBridge: () => bridge }
})

import { JsonlViewer } from './JsonlViewer'
import { activeTabId, tabs } from '../../signals/tabs'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'
import { clearTabLoad } from '../../signals/tab-load'

const TAB = 'tab-unread'
const panel = document.createElement('div')
panel.className = 'chat-panel'
const root = document.createElement('div')
panel.append(root)
document.body.append(panel)

const later = (ms: number): void => { act(() => { vi.advanceTimersByTime(ms) }) }
const page = (what: object): void => { act(() => host.page(TAB, { beforePos: 900, records: [], ...what })) }

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => setTimeout(() => fn(0), 16) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  vi.useFakeTimers()
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500)
  host.loadOlderPage.mockClear()
  host.requestJsonlReplay.mockClear()
  tabs.value = [{ id: TAB, label: 'Session', status: 'connected' } as never]
  activeTabId.value = TAB
  act(() => render(<JsonlViewer />, root))
  act(() => { appendJsonlEntries(TAB, [{ type: 'permission-mode', permissionMode: 'default', _pos: 900 } as never]) })
  act(() => host.status(TAB, { replayComplete: true }))
  later(1000)
})

afterEach(() => {
  act(() => render(null, root))
  forgetJsonlTab(TAB)
  clearTabLoad(TAB)
  activeTabId.value = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('loads until the rows above come', () => {
  expect(root.textContent).toContain('Loading conversation')
  expect(host.loadOlderPage).toHaveBeenCalledExactlyOnceWith(TAB, 900, expect.any(Number), undefined)
  page({ nextPos: 0, records: [{ type: 'user', uuid: 'u', _pos: 0, message: { role: 'user', content: 'the question' } }] })
  later(100)
  expect(root.textContent).toContain('the question')
  expect(root.textContent).not.toContain('Loading conversation')
})

it('is empty when the start of the history has nothing to draw', () => {
  page({ nextPos: 0 })
  expect(root.textContent).toBe('No messages yet.')
})

it('does not wait for ever for a page that no one answers', () => {
  later(15_000)
  later(50)
  expect(host.loadOlderPage).toHaveBeenCalledTimes(2)
  expect(root.textContent).toContain('Loading conversation')
  later(15_000)
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('History not loaded')
  // It goes on asking, and an answer shows the chat.
  later(50)
  expect(host.loadOlderPage).toHaveBeenCalledTimes(3)
  page({ nextPos: 0, records: [{ type: 'user', uuid: 'u', _pos: 0, message: { role: 'user', content: 'the question' } }] })
  later(100)
  expect(root.textContent).toContain('the question')
  expect(root.querySelector('[role="alert"]')).toBeNull()
})

it('says that they did not come, and asks again on Retry', () => {
  page({ unavailable: true })
  later(2000)
  later(50)
  expect(host.loadOlderPage).toHaveBeenCalledTimes(2)
  page({ unavailable: true })
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('History not loaded')
  act(() => root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click())
  expect(host.requestJsonlReplay).toHaveBeenLastCalledWith(TAB)
  act(() => host.status(TAB, { replayComplete: true }))
  later(50)
  later(500)
  expect(host.loadOlderPage).toHaveBeenCalledTimes(3)
  expect(root.textContent).toContain('Loading conversation')
})
