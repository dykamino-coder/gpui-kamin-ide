// @vitest-environment jsdom
//! A visible tail must not pass for the beginning of an offline chat.
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { openDisplaySegment } from '../../lib/open-segment'
import { settleSegmentNav } from '../../signals/segment-nav'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appendJsonlEntries, clearJsonlEntries, forgetJsonlTab, replaceWindowWithSegment } from '../../signals/jsonl'
import { workspaceOnline } from '../../signals/connection'
import { tabScrollMemory } from '../../signals/scroll-memory'
import { activeTabId, tabs } from '../../signals/tabs'
import { ArchivePages } from './ArchivePages'
import { JsonlViewer } from './JsonlViewer'
import styles from './JsonlViewer.module.css'
import buttonStyles from '@kamin/bridge-ui/Button.module.css'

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

const tab = 'tail'
const panel = document.createElement('div')
const root = document.createElement('div')
panel.className = 'chat-panel'
panel.append(root)
document.body.append(panel)
const step = (ms = 50) => act(() => { vi.advanceTimersByTime(ms) })
const moveUp = () => act(() => {
  panel.scrollTop = 0
  panel.dispatchEvent(new WheelEvent('wheel', { deltaY: -10 }))
})
function connection(status: string) {
  act(() => { tabs.value = [{ id: tab, label: 'Long chat', status } as never] })
}
const row = (n: number) => ({
  type: 'user', uuid: 'q' + n, _pos: n * 100, timestamp: new Date(1.8e12 + n * 1000).toISOString(),
  message: { role: 'user' as const, content: 'Question ' + n },
})
const marker = () => root.getElementsByClassName(styles.pageCue!)[0]
const first = () => root.querySelector<HTMLElement>('[data-row-key="q1117"]')!
const top = () => first().getBoundingClientRect().top

function open(start = 1117, count = 10) {
  connection('connected')
  activeTabId.value = tab
  appendJsonlEntries(tab, Array.from({ length: count }, (_, i) => row(start + i)))
  act(() => render(<JsonlViewer />, root))
  act(() => bridge.status(tab, { replayComplete: true }))
  step(200)
}

function reply(page: object, before = 1117) {
  act(() => {
    for (const receive of [...bridge.listeners]) receive(tab, { beforePos: before * 100, records: [], ...page })
  })
}
function refuseTwice(before = 1117, range = {}) {
  reply({ unavailable: true, ...range }, before)
  step(1500)
  reply({ unavailable: true, ...range }, before)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2500)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this.dataset.historyIndex === undefined ? 0
      : Number(this.dataset.historyIndex) * 80 + (marker() ? 134 : 0) - panel.scrollTop
    return { top, bottom: top + 80 } as DOMRect
  })
})
afterEach(() => {
  act(() => render(null, root))
  workspaceOnline.value = true
  activeTabId.value = null
  settleSegmentNav(tab)
  forgetJsonlTab(tab)
  tabScrollMemory.delete(tab)
  bridge.loadOlderPage.mockClear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each(['workspace', 'server', 'both'])('keeps question 1117 and retries after %s reconnect', link => {
  open()
  if (link !== 'server') act(() => { workspaceOnline.value = false })
  if (link !== 'workspace') connection('disconnected')
  moveUp()
  expect(bridge.loadOlderPage).toHaveBeenCalledExactlyOnceWith(tab, 111700, 400, undefined)
  const loading = marker()
  expect(loading?.getAttribute('role')).toBe('status')
  expect(loading?.nextElementSibling).toBe(first())
  expect(top()).toBe(0)
  refuseTwice()
  expect(marker()).toBe(loading)
  expect(marker()?.getAttribute('role')).toBe('alert')
  expect(marker()?.querySelector('button')?.classList.contains(buttonStyles.secondary)).toBe(true)
  expect(top()).toBe(0)
  step(30_000)
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(2)
  act(() => { workspaceOnline.value = true })
  if (link === 'both') expect(bridge.loadOlderPage).toHaveBeenCalledTimes(2)
  if (link !== 'workspace') connection('connected')
  step()
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(3)
  expect(marker()?.getAttribute('role')).toBe('status')
  reply({ records: [row(1116)], nextPos: 0 })
  step()
  expect(marker()).toBeUndefined()
  expect(root.textContent).toContain('Question 1116')
  expect(top()).toBe(0)
  moveUp()
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(3)
})

it('still settles a short chat if adding the loader makes it tall enough', () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => marker() ? 980 : 850)
  open()
  step(15_100)
  step()
  step(15_100)
  expect(marker()?.textContent).toContain('Retry')
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(2)
})

it('keeps a synchronous offline send failure local to the row', () => {
  open()
  const offline = () => { throw Error('offline') }
  bridge.loadOlderPage.mockImplementationOnce(offline).mockImplementationOnce(offline)
  moveUp()
  step(1500)
  expect(marker()?.getAttribute('role')).toBe('alert')
  expect(root.textContent).toContain('Question 1117')
})

it('names a lost reply and lets the reader retry the same cursor', () => {
  open()
  moveUp()
  step(15_100)
  step()
  expect(marker()?.textContent).toContain('Retry')
  act(() => marker()!.querySelector('button')!.click())
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(2)
  reply({ nextPos: 0 })
  expect(marker()).toBeUndefined()
  expect(top()).toBe(0)
})

it('clears the old failure on opening an archive and retries only that range', () => {
  open()
  moveUp()
  refuseTwice()
  act(() => {
    openDisplaySegment(bridge as unknown as KaminBridgeApi, {
      key: 'archive', ts: 'start', fromTs: 'start', toTs: 'end', resident: false, isLatest: false, residentIdx: -1,
    }, 2)
  })
  expect(bridge.loadSegment).toHaveBeenCalledWith(tab, 'start', 'end')
  moveUp()
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(2)
  act(() => {
    settleSegmentNav(tab)
    replaceWindowWithSegment(tab, [row(700), row(701)])
  })
  step()
  expect(marker()).toBeUndefined()
  moveUp()
  const range = { fromTs: '', toTs: 'end' }
  expect(bridge.loadOlderPage).toHaveBeenLastCalledWith(tab, 70000, 400, range)
  refuseTwice(700, range)
  expect(marker()?.getAttribute('role')).toBe('alert')
  act(() => marker()!.querySelector('button')!.click())
  reply({ records: [row(500)], nextPos: 0 }, 700)
  expect(marker()?.getAttribute('role')).toBe('status')
  reply({ records: [row(699)], nextPos: 0, ...range }, 700)
  expect(root.textContent).toContain('Question 699')
  expect(root.textContent).not.toContain('Question 500')
  expect(marker()).toBeUndefined()
})

it.each(['workspace', 'server'])('recovers a pending request on %s reconnect before the deadline', link => {
  open()
  moveUp()
  if (link === 'workspace') {
    act(() => { workspaceOnline.value = false })
    act(() => { workspaceOnline.value = true })
  } else {
    connection('disconnected')
    connection('connected')
  }
  step()
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(2)
  reply({ nextPos: 0 })
  step(16_000)
  expect(marker()).toBeUndefined()
})

it.each(['loading', 'failed'])('keeps the %s row while a returned server sends the chat again', state => {
  open()
  moveUp()
  if (state === 'failed') refuseTwice()
  const shownRow = marker()
  const asked = bridge.loadOlderPage.mock.calls.length
  act(() => {
    clearJsonlEntries(tab)
    appendJsonlEntries(tab, Array.from({ length: 10 }, (_, i) => row(1117 + i)))
  })
  expect(marker()).toBe(shownRow)
  expect(marker()?.getAttribute('role')).toBe('status')
  expect(top()).toBe(0)
  step()
  expect(marker()).toBe(shownRow)
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(asked + 1)
  reply({ nextPos: 0 })
  expect(marker()).toBeUndefined()
})

it('drops the row when the chat that was sent again starts at its beginning', () => {
  open()
  moveUp()
  act(() => {
    clearJsonlEntries(tab)
    appendJsonlEntries(tab, Array.from({ length: 10 }, (_, i) => row(i)))
  })
  step()
  expect(marker()).toBeUndefined()
  expect(bridge.loadOlderPage).toHaveBeenCalledOnce()
})

it('keeps a detached page retryable after the resident store reaches its limit', () => {
  connection('disconnected')
  let approach!: () => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(notify: (events: object[]) => void) {
      approach = () => act(() => notify([{ target: root.querySelector('[data-cursor]'), isIntersecting: true }]))
    }
    observe() {}
    disconnect() {}
  })
  act(() => render(<ArchivePages tab={tab} before={111700} />, root))
  approach()
  expect(marker()?.getAttribute('role')).toBe('status')
  refuseTwice()
  expect(marker()?.getAttribute('role')).toBe('alert')
  connection('connected')
  step()
  expect(bridge.loadOlderPage).toHaveBeenLastCalledWith(tab, 111700, 64, undefined)
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(3)
  reply({ nextPos: 0, records: [row(0)] })
  step()
  expect(marker()).toBeUndefined()
  expect(root.textContent).toContain('Question 0')
})

it('unfolds resident rows before asking and leaves the real beginning alone', () => {
  open(0, 24)
  expect(root.querySelector('[data-row-key="q0"]')).toBeNull()
  moveUp()
  expect(root.querySelector('[data-row-key="q0"]')).toBeTruthy()
  expect(bridge.loadOlderPage).not.toHaveBeenCalled()
  expect(marker()).toBeUndefined()
  moveUp()
  step()
  expect(bridge.loadOlderPage).not.toHaveBeenCalled()
  expect(marker()).toBeUndefined()
})
