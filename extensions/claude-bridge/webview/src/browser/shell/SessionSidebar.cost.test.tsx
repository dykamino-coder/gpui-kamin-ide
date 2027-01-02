// @vitest-environment jsdom
//! Считаем построенные строки до сравнения DOM, включая строки с прежним текстом.
import { options, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { SavedSession, TabInfo } from '@kamin/bridge-contracts/types'
import { tabs, activeTabId, pinnedTabs } from '../../signals/tabs'
import { savedSessionsSignal } from '../../signals/saved-sessions'
import { shellState } from './state'
import { SessionSidebar } from './SessionSidebar'

const folder = (i: number) => '/p' + i % 30
const live = (i: number) => ({
  id: 't' + i, label: 'Live ' + i, cwd: folder(i), status: 'connected', createdAt: new Date().toISOString(),
}) as TabInfo
const past = (i: number) => ({
  conversationId: 'c' + i, label: 'Past ' + i, cwd: folder(i), lastActivity: new Date(i * 60000).toISOString(),
}) as SavedSession
const expand = (expandedProjects: string[]) => { shellState.value = { ...shellState.peek(), expandedProjects } }
const original = options.vnode
afterEach(() => {
  options.vnode = original
  act(() => render(null, document.body))
  tabs.value = []
  savedSessionsSignal.value = []
  activeTabId.value = null
  pinnedTabs.value = new Set()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each([5, 150])('builds only changed rows among %i live chats and 2000 saved', async size => {
  tabs.value = Array.from({ length: size }, (_, i) => live(i))
  savedSessionsSignal.value = Array.from({ length: 2000 }, (_, i) => past(i))
  activeTabId.value = 't0'
  expand([])
  let rows = 0
  options.vnode = node => {
    original?.(node)
    if (node.type === 'div' && String((node.props as { class?: string }).class).startsWith('ws-session-row')) rows++
  }
  await act(async () => render(<SessionSidebar />, document.body))
  expect(rows).toBe(size)
  const measure = async (change: () => void) => {
    rows = 0
    const start = performance.now()
    await act(async () => change())
    return { ms: performance.now() - start, rows }
  }
  const open: { ms: number; rows: number }[] = []
  const update = []
  for (let i = 0; i < 13; i++) {
    open.push(await measure(() => expand([folder(0)])))
    update.push(await measure(() => {
      tabs.value = tabs.peek().map((tab, index) => index ? { ...tab } : { ...tab, asks: !tab.asks })
    }))
    await measure(() => expand([]))
  }
  const median = (samples: typeof open) => samples.slice(2).sort((a, b) => a.ms - b.ms)[5]
  console.log({ size, expand: median(open), update: median(update) })
  expect(update.map(s => s.rows)).toEqual(Array(13).fill(1))
  expect(open.map(s => s.rows)).toEqual(Array(13).fill(20))
})

it('updates ages on a single clock and catches up after a hidden tab', () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const interval = vi.spyOn(window, 'setInterval')
  tabs.value = [live(0), live(1)]
  act(() => render(<SessionSidebar />, document.body))
  const age = () => document.querySelector('.session-time')?.textContent
  expect(age()).toBe('now')
  act(() => { vi.advanceTimersByTime(60000) })
  expect(age()).toBe('1m')
  expect(interval).toHaveBeenCalledTimes(1)
  hidden.mockReturnValue(true)
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  act(() => { vi.advanceTimersByTime(7200000) })
  expect(age()).toBe('1m')
  hidden.mockReturnValue(false)
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(age()).toBe('2h')
})

it('keeps the pointed row still and preserves keyboard focus across inserts and disclosure', () => {
  tabs.value = [live(0), live(1)]
  savedSessionsSignal.value = [past(0)]
  expand([])
  act(() => render(<SessionSidebar />, document.body))
  const list = document.querySelector<HTMLElement>('.ws-projects')!
  const row = list.querySelectorAll<HTMLElement>('.ws-session-row')[1]
  const button = row.querySelector('button')!
  button.focus()
  button.dispatchEvent(new Event('pointerover', { bubbles: true }))
  list.scrollTop = 50
  row.getBoundingClientRect = () => new DOMRect(0, list.querySelectorAll('.ws-session-row').length * 38 - list.scrollTop, 200, 36)
  const top = row.getBoundingClientRect().top
  act(() => expand([folder(0)]))
  expect(row.getBoundingClientRect().top).toBe(top)
  act(() => { tabs.value = [live(0), live(30), live(1)] })
  expect(row.getBoundingClientRect().top).toBe(top)
  act(() => { tabs.value = [live(1)] })
  expect(row.getBoundingClientRect().top).toBe(top)
  expect(document.activeElement).toBe(button)
})

it('moves focus with the conversation and counts it once even across folders', () => {
  tabs.value = [live(2)]
  savedSessionsSignal.value = [past(1), past(31), { ...past(0), cwd: '' }]
  expand([folder(1)])
  act(() => render(<SessionSidebar />, document.body))
  const projects = () => [...document.querySelectorAll('.ws-project-header')].map(el => el.textContent)
  expect(projects()).toEqual(['No folder1', 'p21', 'p12'])
  const open = () => document.querySelector<HTMLElement>('[data-conversation="c1"] .ws-session-open')!
  open().focus()
  act(() => { tabs.value = [live(2), { ...live(0), conversationId: 'c1' }] })
  expect(projects()).toEqual(['No folder1', 'p01', 'p21', 'p11'])
  expect(document.querySelectorAll('[data-conversation="c1"]')).toHaveLength(1)
  expect(open().textContent).toContain('Live 0')
  expect(document.activeElement).toBe(open())
  act(() => { tabs.value = [live(2)] })
  expect(document.activeElement).toBe(open())
  expect(projects()).toEqual(['No folder1', 'p21', 'p12'])
})

it('does not read collapsed history on a live update, selection or pin', () => {
  const saved = past(0)
  const read = vi.spyOn(Object.defineProperty(saved, 'cwd', { configurable: true, get: () => folder(0) }), 'cwd', 'get')
  const date = vi.spyOn(Object.defineProperty(saved, 'lastActivity', { configurable: true, get: () => '' }), 'lastActivity', 'get')
  tabs.value = [live(0), live(1)]
  savedSessionsSignal.value = [saved, past(30)]
  expand([])
  act(() => render(<SessionSidebar />, document.body))
  expect(read).toHaveBeenCalledOnce()
  act(() => { activeTabId.value = 't1' })
  act(() => { pinnedTabs.value = new Set(['t1']) })
  act(() => { tabs.value = tabs.peek().map(tab => ({ ...tab, sessionTitle: 'Same' })) })
  expect(read).toHaveBeenCalledOnce()
  expect(date).not.toHaveBeenCalled()
  expect(document.querySelector('.ws-session-row.selected')?.textContent).toContain('2 · Same')
  expect(document.querySelector('.ws-session-row.selected .pinned')).toBeTruthy()
})

it('moves the selection plate both ways without enumerating all rows', async () => {
  tabs.value = [live(0), live(1)]
  activeTabId.value = 't1'
  await act(async () => render(<SessionSidebar />, document.body))
  const list = document.querySelector<HTMLElement>('.ws-projects')!
  const plate = list.querySelector<HTMLElement>(':scope > div > i:last-child')!
  expect(plate.hasAttribute('data-lit')).toBe(true)
  const all = vi.spyOn(list, 'querySelectorAll')
  const [a, b] = [...list.getElementsByClassName('ws-session-row')]
  a.getBoundingClientRect = () => new DOMRect(0, 38, 100, 36)
  b.getBoundingClientRect = () => new DOMRect(0, 76, 100, 36)
  for (const id of ['t0', 't1']) {
    await act(async () => { activeTabId.value = id })
    expect(plate.style.transform).toContain(id === 't0' ? '38px' : '76px')
  }
  expect(all).not.toHaveBeenCalled()
})
