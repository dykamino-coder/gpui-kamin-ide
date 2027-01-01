// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

type Listener = (tab: string, value: unknown) => void
const host = vi.hoisted(() => ({
  reply: undefined as Listener | undefined,
  status: undefined as Listener | undefined,
  onJsonlStatus(fn: Listener) { host.status = fn; return () => { host.status = undefined } },
  requestJsonlReplay: vi.fn(), reportBoundTab: vi.fn(),
  onOlderPage(fn: Listener) { host.reply = fn; return () => { host.reply = undefined } },
  setLayout() {}, warmSession() {}, loadOlderPage: vi.fn(),
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => host }))

import { JsonlViewer } from './JsonlViewer'
import { segmentIndexByTab } from '../../signals/all-segments'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'
import { applyTabSwitch, tabs } from '../../signals/tabs'
import { boundTabId, sessionBindingPending } from '../../signals/session-binding'
import { submissions } from '../../signals/submissions'
import { clearTabLoad, noUsageBefore } from '../../signals/tab-load'

const root = document.createElement('div')
root.className = 'chat-panel'
const choose = (tab: string, seq: number) => act(() => { applyTabSwitch(tab, seq, 1) })
const say = (status: unknown) => act(() => { host.status!('b', status) })
const row = (tab: string, text: string) => act(() => {
  appendJsonlEntries(tab, [{ type: 'user', uuid: text, message: { role: 'user', content: text } } as never])
})
let seq = 0

beforeEach(() => {
  vi.useFakeTimers()
  host.loadOlderPage.mockClear()
  document.body.append(root)
  tabs.value = ['a', 'b', 'c'].map(id => ({ id, status: 'connected' }) as never)
  row('a', 'Previous')
  choose('a', ++seq)
  act(() => render(<JsonlViewer />, root))
  host.reportBoundTab.mockClear()
  choose('b', ++seq)
})

afterEach(() => {
  act(() => render(null, root))
  root.remove()
  for (const id of ['a', 'b', 'c']) {
    clearTabLoad(id)
    forgetJsonlTab(id)
  }
  submissions.value = new Map()
  segmentIndexByTab.value = new Map()
  boundTabId.value = null
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it.each(['a', 'b'])('keeps the inset with the visible rows when only %s has a history rail', (tab) => {
  act(() => {
    segmentIndexByTab.value = new Map([[tab, {
      boundaries: [{ ts: '2026-01-01T00:00:00Z' }], counts: [3, 1],
    }]])
  })
  const inset = () => !!root.querySelector('[data-rail-space]')
  choose('a', ++seq)
  expect(inset()).toBe(tab === 'a')
  choose('b', ++seq)
  expect(root.textContent).toContain('Previous')
  expect(inset()).toBe(tab === 'a')
  row('b', 'Next')
  say({ replayComplete: true })
  expect(root.textContent).toContain('Next')
  expect(inset()).toBe(tab === 'b')
})

it('does not draw the previous rows again with the state of the chat that opens', () => {
  choose('a', ++seq)
  act(() => {
    appendJsonlEntries('a', [
      { type: 'assistant', uuid: 'failed', isApiErrorMessage: true, error: 'rate_limit', message: { role: 'assistant', content: [{ type: 'text', text: 'The turn failed' }] } },
      { type: 'user', uuid: 'asked', message: { role: 'user', content: 'Aside' } },
      { type: 'user', uuid: 'later', message: { role: 'user', content: 'Moved on' } },
    ] as never)
    submissions.value = new Map([['a', [{ id: 'aside', uuid: 'asked', state: 'uncertain', text: 'Aside' } as never]]])
  })
  const rows = () => root.querySelector('[class*="container"]')!.textContent
  const before = rows()
  expect(before).toContain('The turn failed')
  expect(root.querySelector('.submission-status')).toBeTruthy()
  choose('b', ++seq)
  expect(rows()).toBe(before)
  expect(root.querySelector('.submission-status')).toBeTruthy()
})

it('keeps the previous rows inert until the entire requested window is laid out', () => {
  say({ replayComplete: false, opening: true })
  row('b', 'Intermediate')
  expect(root.textContent).toContain('Previous')
  expect(root.textContent).not.toContain('Intermediate')
  expect(root.querySelector('[inert]')).toBeTruthy()
  expect(host.reportBoundTab).not.toHaveBeenCalled()
  row('b', 'Last')
  say({ replayComplete: true })
  expect(root.textContent).toContain('Last')
  expect(root.textContent).not.toContain('Previous')
  expect(host.reportBoundTab).toHaveBeenCalledExactlyOnceWith('b', seq, 1)
})

it('keeps a late queued receipt together with its history', () => {
  say({ replayComplete: false, opening: true })
  row('b', 'Answer')
  act(() => {
    submissions.value = new Map([['b', [
      { id: 'next', state: 'queued', text: 'Future', timestamp: '2026-12-14T09:00:00Z' } as never,
    ]]])
  })
  expect(root.textContent).toContain('Previous')
  expect(root.textContent).not.toContain('Future')
  say({ replayComplete: true })
  expect(root.textContent).toContain('Answer')
  expect(root.textContent).toContain('Future')
})

it('forgets the usage coverage of an old window when replay starts again', () => {
  say({ replayComplete: false, opening: true })
  row('b', 'Window')
  say({ replayComplete: true, noUsageBefore: 900 })
  expect(noUsageBefore.peek().get('b')).toBe(900)
  say({ replayComplete: false })
  expect(noUsageBefore.peek().has('b')).toBe(false)
})

it('retires the old frame by 400 ms and discards a stale completion', () => {
  act(() => { vi.advanceTimersByTime(399) })
  expect(root.textContent).toContain('Previous')
  act(() => { vi.advanceTimersByTime(1) })
  expect(root.textContent).not.toContain('Previous')
  expect(root.textContent).toContain('Loading conversation')
  choose('c', ++seq)
  say({ replayComplete: true })
  expect(host.reportBoundTab).not.toHaveBeenCalled()
  act(() => { host.status!('c', { status: 'watching', answered: true }) })
  row('c', 'Chosen')
  expect(host.reportBoundTab).toHaveBeenCalledExactlyOnceWith('c', seq, 1)
})

it('does not change the scroll range if an older page arrives during a drag', () => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500)
  act(() => {
    appendJsonlEntries('b', [{ type: 'user', uuid: 'last', _pos: 900, message: { role: 'user', content: 'Last' } } as never])
  })
  say({ replayComplete: true })
  act(() => { vi.advanceTimersByTime(100) })
  expect(host.loadOlderPage).toHaveBeenCalledWith('b', 900, expect.any(Number), undefined)
  act(() => { root.dispatchEvent(new Event('pointerdown')) })
  act(() => { host.reply!('b', { beforePos: 900, records: [
    { type: 'user', uuid: 'first', _pos: 0, message: { role: 'user', content: 'Earlier' } },
  ] }) })
  expect(root.textContent).not.toContain('Earlier')
  act(() => { document.dispatchEvent(new Event('pointerup')) })
  expect(root.textContent).toContain('Earlier')
})

it('reports the selected chat even when Markdown preparation never answers', () => {
  const postTask = vi.fn(() => new Promise<void>(() => {}))
  vi.stubGlobal('scheduler', { postTask })
  say({ replayComplete: false, opening: true })
  act(() => { appendJsonlEntries('b', [1, 2].map(n => ({
    type: 'assistant', uuid: 'answer' + n, message: { role: 'assistant', id: String(n), content: 'Waiting for ' + n },
  } as never))) })
  say({ replayComplete: true })
  expect(postTask).toHaveBeenCalled()
  expect(host.reportBoundTab).not.toHaveBeenCalled()
  act(() => { vi.advanceTimersByTime(21_000) })
  expect(host.reportBoundTab).toHaveBeenCalledExactlyOnceWith('b', seq, 1)
})

it('gives Retry its own deadline after a partial replay', () => {
  say({ replayComplete: false, opening: true })
  row('b', 'Partial')
  act(() => { vi.advanceTimersByTime(21_000) })
  const retry = Array.from(root.querySelectorAll('button')).find(b => b.textContent === 'Retry')
  expect(retry).toBeTruthy()
  act(() => { retry!.click() })
  expect(root.textContent).not.toContain('Retry')
  act(() => { vi.advanceTimersByTime(21_000) })
  expect(root.textContent).toContain('Retry')
  expect(root.textContent).not.toContain('Partial')
  say({ replayComplete: true })
  expect(root.textContent).toContain('Partial')
  expect(sessionBindingPending.value).toBe(false)
})

it.each(['offline', 'unknown', 'absent', 'interrupted'])('releases held letters for a %s history', kind => {
  if (kind === 'offline') say({ historyOffline: true, status: 'offline' })
  if (kind === 'unknown') say({ unknownTab: true, replayComplete: true })
  if (kind === 'interrupted') {
    say({ replayComplete: false, opening: true })
    row('b', 'Partial')
  }
  act(() => { vi.advanceTimersByTime(21_000) })
  expect(host.reportBoundTab).toHaveBeenCalledExactlyOnceWith('b', seq, 1)
  expect(root.textContent).not.toContain('Partial')
  expect(root.textContent).not.toContain('Previous')
  if (kind !== 'offline') expect(sessionBindingPending.value).toBe(true)
})
