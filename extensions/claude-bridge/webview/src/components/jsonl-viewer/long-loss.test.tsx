// @vitest-environment jsdom
//! The mounted chat and its workspace listeners across a missed window of rows.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { EVENT } from '@kamin/bridge-contracts/page-events'
import { createBridgeTransport } from '@kamin/bridge-browser-client/transport'

const host = vi.hoisted(() => ({
  listeners: new Set<(frame: unknown) => void>(),
  load: vi.fn(),
  postMessage: vi.fn(),
  getState: () => null,
  setState: () => {},
  onHostMessage(fn: (frame: unknown) => void) {
    host.listeners.add(fn)
    return () => { host.listeners.delete(fn) }
  },
}))
vi.mock('../../lib/webview-api', () => ({ vscodeApi: host, sendToWorkspaceHost: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

import { listenToWorkspace } from '../../hooks/bridge-listeners/workspace'
import { createReplays, listenToTranscript } from '../../hooks/bridge-listeners/transcript'
import { activeTabId, tabs } from '../../signals/tabs'
import { forgetJsonlTab, getJsonlEntries, getJsonlGeneration, setArchivedView, replaceWindowWithSegment, trimTabToWindow } from '../../signals/jsonl'
import { rememberScroll, tabScrollMemory } from '../../signals/scroll-memory'
import { setSegmentIndex, dropSegmentIndex } from '../../signals/all-segments'
import { chatAtBottom } from '../../signals/ui'
import buttonStyles from '@kamin/bridge-ui/Button.module.css'
import { JsonlViewer } from './JsonlViewer'

const tab = 'reading'
let bridge: KaminBridgeApi
const panel = document.createElement('div')
panel.className = 'chat-panel'
const root = document.createElement('div')
panel.append(root)
document.body.append(panel)
const cleanups: Array<() => void> = []
function send(channel: string, ...args: unknown[]) {
  for (const receive of [...host.listeners]) receive({ kind: 'event', channel, args })
}

const rows = (start: number, count: number) => Array.from({ length: count }, (_, i) => {
  const n = start + i
  return { type: 'user', uuid: 'u' + n, parentUuid: 'u' + (n - 1), _pos: n * 100, _posEnd: n * 100 + 100,
    timestamp: new Date(1.8e12 + n * 1000).toISOString(), message: { role: 'user', content: 'line ' + n } }
})

function snapshot(start: number, count: number, historyId = 'same') {
  act(() => {
    send('workspace:snapshot-start', [], tab)
    send('jsonl-status', tab, { status: 'watching', replayComplete: false })
    send('jsonl-entries', tab, rows(start, count))
    send('jsonl-status', tab, { status: 'watching', replayComplete: true, historyId })
    send('workspace:snapshot-end')
  })
}

function open() {
  vi.useFakeTimers()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this.dataset.historyIndex === undefined ? 0 : Number(this.dataset.historyIndex) * 80 - panel.scrollTop
    return { top, bottom: top + 80 } as DOMRect
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(480)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(9000)
  const transport = createBridgeTransport(host, window)
  bridge = new Proxy({}, { get: (_, name: string) => {
    if (name === 'loadOlderPage') return host.load
    if (name.startsWith('on')) return (fn: (...args: unknown[]) => void) => transport.sub(EVENT[name as keyof typeof EVENT], fn)
    return () => {}
  } }) as KaminBridgeApi
  const page = { role: 'chat', panel: 'chat', bridge, history: true, agentData: false, lists: false,
    promptDebounceTimers: { current: new Map() } } as const
  cleanups.push(listenToWorkspace(page), listenToTranscript(page, createReplays()))
  tabs.value = [{ id: tab, status: 'connected' } as never]
  snapshot(100, 100)
  rememberScroll(tab, { atBottom: false, scrollTop: 4000, anchor: { key: 'u150', offset: -7 } })
  act(() => render(<JsonlViewer />, root))
  act(() => { vi.advanceTimersByTime(100) })
  expect(chatAtBottom.peek()).toBe(false)
  expect(root.querySelector('[data-row-key="u150"]')).toBeTruthy()
}

afterEach(() => {
  act(() => render(null, root))
  for (const cleanup of cleanups.splice(0)) cleanup()
  host.listeners.clear()
  host.load.mockClear()
  forgetJsonlTab(tab)
  dropSegmentIndex(tab)
  tabScrollMemory.delete(tab)
  activeTabId.value = null
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each([201, 1000, 5000])('keeps the middle reader through %i missed records', count => {
  open()
  const generation = getJsonlGeneration(tab)
  const line = root.querySelector('[data-row-key="u150"]')
  snapshot(count, 200)
  expect(getJsonlGeneration(tab)).toBe(generation)
  expect(root.querySelector('[data-row-key="u150"]')?.getBoundingClientRect().top).toBe(-7)
  expect(root.querySelector('[data-row-key="u150"]')).toBe(line)
  expect(chatAtBottom.peek()).toBe(false)
  expect(getJsonlEntries(tab).map(row => row.uuid)).toEqual([...rows(100, 100), ...rows(count, 200)].map(row => row.uuid))
  expect(host.load).not.toHaveBeenCalled()
  approach()
  for (let cursor = count; cursor > 200;) {
    const from = Math.max(0, cursor - 200)
    expect(host.load.mock.lastCall?.slice(0, 2)).toEqual([tab, cursor * 100])
    reply(cursor, from)
    cursor = from
  }
  expect(host.load).toHaveBeenCalledTimes(Math.ceil((count - 200) / 200))
  expect(root.textContent).not.toContain('missing messages')
  expect(getJsonlEntries(tab).map(row => row.uuid)).toEqual(rows(100, count + 100).map(row => row.uuid))
  expect(root.querySelector('[data-row-key="u195"]')).toBeTruthy()
})

it.each([false, true])('marks what the host missed while its own server was away (a snapshot follows: %s)', follows => {
  open()
  // The host found its server again: its newest page comes as rows, without a snapshot.
  const [first, ...rest] = rows(600, 200)
  act(() => send('jsonl-entries', tab, [{ ...first, _since: 60000 }, ...rest]))
  act(() => { vi.advanceTimersByTime(50) })
  if (follows) snapshot(600, 200)
  expect(getJsonlEntries(tab).map(row => row.uuid)).toEqual([...rows(100, 100), ...rows(600, 200)].map(row => row.uuid))
  expect(root.querySelector('[data-row-key="u150"]')?.getBoundingClientRect().top).toBe(-7)
  approach()
  reply(600, 400)
  reply(400, 200)
  expect(gapRow()).toBeNull()
  expect(getJsonlEntries(tab).map(row => row.uuid)).toEqual(rows(100, 700).map(row => row.uuid))
})

it('marks nothing where the newest page goes on from the held rows', () => {
  open()
  act(() => send('jsonl-entries', tab, rows(200, 200).map((row, i) => i ? row : { ...row, _since: 20000 })))
  act(() => {
    panel.scrollTop = 95 * 80 + 7
    panel.dispatchEvent(new Event('scroll'))
  })
  act(() => { vi.advanceTimersByTime(50) })
  expect(root.textContent).not.toContain('missing messages')
  expect(host.load).not.toHaveBeenCalled()
})

function approach() {
  act(() => {
    panel.scrollTop = 95 * 80 + 7
    panel.dispatchEvent(new Event('scroll'))
  })
  act(() => { vi.advanceTimersByTime(50) })
  expect(root.textContent).toContain('Loading missing messages')
}

function reply(before: number, next: number, records = rows(next, before - next)) {
  act(() => send('jsonl:older-page', tab, { beforePos: before * 100, nextPos: next * 100, records }))
  act(() => { vi.advanceTimersByTime(50) })
}

const unavailable = (before: number) => act(() => send('jsonl:older-page', tab, { beforePos: before * 100, records: [], unavailable: true }))
const gapRow = () => root.querySelector('[data-row-key="gap:19900"]')
it('recovers an unavailable gap without input, then stops retrying after two refusals', () => {
  open()
  snapshot(600, 200)
  approach()
  const status = gapRow()?.querySelector('[role="status"]')
  unavailable(600)
  act(() => { vi.advanceTimersByTime(1499) })
  expect(host.load).toHaveBeenCalledTimes(1)
  expect(gapRow()?.querySelector('button')).toBeNull()
  act(() => { vi.advanceTimersByTime(1) })
  expect(host.load).toHaveBeenCalledTimes(2)
  expect(status?.querySelector('svg[aria-label="KBridge"]')).toBeTruthy()
  expect(host.load.mock.calls[1]).toEqual(host.load.mock.calls[0])
  reply(600, 400)
  expect(host.load.mock.lastCall?.[1]).toBe(40000)
  unavailable(400)
  act(() => { vi.advanceTimersByTime(1500) })
  expect(host.load).toHaveBeenCalledTimes(4)
  unavailable(400)
  act(() => { vi.advanceTimersByTime(30_000) })
  expect(host.load).toHaveBeenCalledTimes(4)
  const retry = gapRow()?.querySelector<HTMLButtonElement>('[role="alert"] button')
  expect(retry?.classList.contains(buttonStyles.secondary)).toBe(true)
  expect(gapRow()?.querySelector('[role="alert"]')).toBe(status)
  expect(retry?.textContent).toContain('Retry')
  act(() => retry!.click())
  act(() => { vi.advanceTimersByTime(50) })
  reply(400, 200)
  expect(gapRow()).toBeNull()
  expect(getJsonlEntries(tab).map(row => row.uuid)).toEqual(rows(100, 700).map(row => row.uuid))
})

it.each(['the page', 'the host'])('asks again without a click when %s is connected again', side => {
  open()
  snapshot(600, 200)
  approach()
  for (let refused = 0; refused < 2; refused++) {
    unavailable(600)
    act(() => { vi.advanceTimersByTime(1500) })
  }
  expect(gapRow()?.querySelector('button')).toBeTruthy()
  expect(host.load).toHaveBeenCalledTimes(2)
  if (side === 'the page') snapshot(600, 200)
  else for (const status of ['reconnecting', 'connected']) act(() => { tabs.value = [{ id: tab, status } as never] })
  act(() => { vi.advanceTimersByTime(50) })
  expect(gapRow()?.querySelector('button')).toBeNull()
  expect(host.load).toHaveBeenCalledTimes(3)
  reply(600, 400)
  reply(400, 200)
  expect(getJsonlEntries(tab).map(row => row.uuid)).toEqual(rows(100, 700).map(row => row.uuid))
})

it('retries a lost reply, follows an empty advancing page and rejects stale answers', () => {
  open()
  snapshot(600, 200)
  approach()
  act(() => { vi.advanceTimersByTime(16_000) })
  expect(gapRow()?.textContent).toContain('Retry')
  act(() => gapRow()!.querySelector('button')!.click())
  act(() => { vi.advanceTimersByTime(50) })
  expect(host.load).toHaveBeenCalledTimes(2)
  reply(600, 500, [])
  expect(host.load.mock.lastCall?.[1]).toBe(50000)
  reply(600, 400)
  expect(getJsonlEntries(tab)).toHaveLength(300)
  snapshot(700, 20, 'another')
  reply(500, 300)
  expect(getJsonlEntries(tab).map(row => row.uuid)).toEqual(rows(700, 20).map(row => row.uuid))
})

it('keeps an earlier gap through another snapshot and drops both on compaction', () => {
  open()
  snapshot(400, 25)
  snapshot(600, 25)
  expect(getJsonlEntries(tab)).toHaveLength(150)
  approach()
  unavailable(400)
  act(() => {
    send('jsonl-status', tab, { status: 'watching', compacted: true })
    send('jsonl-entries', tab, rows(0, 5))
    send('jsonl-status', tab, { status: 'watching', replayComplete: true, historyId: 'new' })
  })
  reply(400, 200)
  act(() => { vi.advanceTimersByTime(2000) })
  expect(host.load.mock.calls.filter(([, cursor]) => cursor === 40000)).toHaveLength(1)
  expect(getJsonlEntries(tab)).toHaveLength(5)
  expect(root.textContent).not.toContain('missing messages')
})

it.each([[100, 'u200'], [105, 'u405']])('keeps the offset at timeline index %i while closing a gap', (index, expected) => {
  open()
  snapshot(401, 200)
  approach()
  act(() => {
    panel.scrollTop = index * 80 + 7
    panel.dispatchEvent(new Event('scroll'))
  })
  reply(401, 201)
  reply(201, 1)
  expect(tabScrollMemory.get(tab)?.anchor?.key).toBe(expected)
  expect(root.querySelector('[data-row-key="' + expected + '"]')?.getBoundingClientRect().top).toBe(-7)
})

it('keeps the archive separate, then lets a trimmed break go with its older rows', () => {
  open()
  act(() => {
    setArchivedView(tab, '', 'end')
    replaceWindowWithSegment(tab, rows(0, 10))
  })
  snapshot(500, 20)
  expect(getJsonlEntries(tab)).toHaveLength(10)
  act(() => setArchivedView(tab, null))
  expect(getJsonlEntries(tab)).toHaveLength(120)
  act(() => { trimTabToWindow(tab, 20) })
  expect(root.textContent).not.toContain('missing messages')
  expect(getJsonlEntries(tab)[0]?.uuid).toBe('u500')
})

it('honours rewound ranges on both sides of the unread boundary', () => {
  open()
  snapshot(401, 200)
  approach()
  act(() => setSegmentIndex(tab, { boundaries: [], counts: [], left: [[19800, 20300]] }))
  reply(401, 201, rows(203, 198))
  reply(201, 1, rows(1, 197))
  expect(root.querySelector('[data-row-key="u197"]')).toBeTruthy()
  expect(root.querySelector('[data-row-key="u198"]')).toBeNull()
  expect(root.querySelector('[data-row-key="u203"]')).toBeTruthy()
})
