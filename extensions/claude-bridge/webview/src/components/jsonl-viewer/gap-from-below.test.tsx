// @vitest-environment jsdom
//! A reader who climbs from the end meets a break in the history: its pages come above what he reads.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

const page = vi.hoisted(() => ({ asked: [] as number[], listeners: new Set<(tab: string, page: object) => void>() }))
const bridge = new Proxy({
  onOlderPage: (fn: (tab: string, page: object) => void) => { page.listeners.add(fn); return () => page.listeners.delete(fn) },
  loadOlderPage: (_tab: string, before: number) => { page.asked.push(before) },
} as Record<string, unknown>, { get: (api, name: string) => api[name] ?? (name.startsWith('on') ? () => () => {} : () => {}) }) as unknown as KaminBridgeApi
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

import { continuesAfter } from '../../signals/history-gaps'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'
import { heldRows } from '../../signals/jsonl-store'
import { rememberScroll, tabScrollMemory } from '../../signals/scroll-memory'
import { activeTabId, tabs } from '../../signals/tabs'
import type { JsonlEntryData } from '../../types/jsonl'
import { JsonlViewer } from './JsonlViewer'

const TAB = 'climb'
const ROW = 80
const panel = document.createElement('div')
panel.className = 'chat-panel'
const root = document.createElement('div')
panel.append(root)
document.body.append(panel)

const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({
  type: 'user', uuid: `u${from + i}`, _pos: (from + i) * 100, _posEnd: (from + i + 1) * 100, message: { role: 'user', content: `line ${from + i}` },
})) as unknown as JsonlEntryData[]

const place = (key: string) => root.querySelector(`[data-row-key="${key}"]`)?.getBoundingClientRect().top
const pass = () => act(() => { vi.advanceTimersByTime(50) })
const scrollTo = (top: number) => {
  act(() => {
    panel.scrollTop = top
    panel.dispatchEvent(new Event('scroll'))
  })
  pass()
}
const reply = (before: number, from: number) => {
  act(() => { for (const fn of [...page.listeners]) fn(TAB, { beforePos: before * 100, nextPos: from * 100, records: rows(from, before) }) })
  pass()
}

beforeEach(() => {
  vi.useFakeTimers()
  page.asked = []
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this.dataset.historyIndex === undefined ? 0 : Number(this.dataset.historyIndex) * ROW - panel.scrollTop
    return { top, bottom: top + ROW } as DOMRect
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(480)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(50_000)
  tabs.value = [{ id: TAB, status: 'connected' } as never]
  // The first hundred, a break of three hundred records, and the newest two hundred.
  appendJsonlEntries(TAB, rows(100, 200))
  continuesAfter(TAB, heldRows(TAB), rows(500, 700))
  appendJsonlEntries(TAB, rows(500, 700))
  activeTabId.value = TAB
})

afterEach(() => {
  act(() => render(null, root))
  forgetJsonlTab(TAB)
  tabScrollMemory.delete(TAB)
  tabs.value = []
  activeTabId.value = null
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** The break is the 101st row; its top is 7 px above the screen. */
const AT_BREAK = 100 * ROW + 7

function open(key: string) {
  rememberScroll(TAB, { atBottom: false, scrollTop: 0, anchor: { key, offset: 0 } })
  act(() => render(<JsonlViewer />, root))
  pass()
  scrollTo(AT_BREAK)
  expect(place('gap:19900')).toBe(-7)
}

it('keeps the row under the break where it is while the pages come, up to the last one', () => {
  open('u505')
  expect(tabScrollMemory.get(TAB)?.anchor?.key).toBe('u500')
  expect(page.asked).toEqual([500 * 100])
  reply(500, 300)
  expect(place('u500')).toBe(ROW - 7)
  expect(place('u499')).toBe(-7)
  reply(300, 200)
  expect(place('gap:19900')).toBeUndefined()
  expect(place('u500')).toBe(ROW - 7)
})

it('shows the first missed row in the place of the break to a reader who comes from above', () => {
  open('u195')
  expect(tabScrollMemory.get(TAB)?.anchor?.key).toBe('gap:19900')
  reply(500, 200)
  expect(place('u200')).toBe(-7)
})