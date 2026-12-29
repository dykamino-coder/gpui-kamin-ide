// @vitest-environment jsdom
// Real row rendering across loaded, evicted and partially restored pages.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

type Listener = (tab: string, value: unknown) => void
const bridgeMock = vi.hoisted(() => ({
  status: (() => {}) as Listener,
  page: (() => {}) as Listener,
  loadOlderPage: vi.fn(),
  requestJsonlReplay: vi.fn(),
}))
vi.mock('../../hooks/useBridge', () => {
  const bridge = {
    onJsonlStatus: (fn: typeof bridgeMock.status) => { bridgeMock.status = fn; return () => {} },
    onOlderPage: (fn: typeof bridgeMock.page) => { bridgeMock.page = fn; return () => {} },
    loadOlderPage: bridgeMock.loadOlderPage, requestJsonlReplay: bridgeMock.requestJsonlReplay,
    setLayout() {}, reportBoundTab() {},
  }
  return { useBridge: () => bridge }
})

import { showSystemLines } from '../../signals/turn-steps'
import { ArchivePages } from './ArchivePages'
import { captureAnchor } from './scroll-anchor'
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

it('walks past bookkeeping in a mirror page without an explicit cursor', () => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500)
  jsonlEntriesByTab.value = new Map([[TAB, [user(1000, 'latest')] as never]])
  activeTabId.value = TAB
  act(() => render(<JsonlViewer />, root))
  act(() => bridgeMock.status(TAB, { replayComplete: true }))
  act(() => { vi.advanceTimersByTime(50) })
  expect(bridgeMock.loadOlderPage).toHaveBeenLastCalledWith(TAB, 1000, expect.any(Number), undefined)
  answer(1000, [{ type: 'cost-state', _pos: 600 }])
  expect(bridgeMock.loadOlderPage).toHaveBeenLastCalledWith(TAB, 600, expect.any(Number), undefined)
  answer(600, [user(0, 'early prompt')])
  act(() => { vi.advanceTimersByTime(100) })
  expect(root.textContent).toContain('early prompt')
})

const user = (_pos: number, content: unknown) => ({
  type: 'user', _pos, uuid: 'row-' + _pos, timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content },
})

function answer(beforePos: number, records: unknown[]) {
  act(() => bridgeMock.page(TAB, { beforePos, records }))
}

function archive() {
  let visit!: (cursor: number, show?: boolean) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void) {
      visit = (cursor, isIntersecting = true) => {
        const target = root.querySelector('[data-cursor="' + cursor + '"]')!
        act(() => callback([{ target, isIntersecting }]))
      }
    }
    observe() {}
    disconnect() {}
  })
  act(() => render(<ArchivePages tab={TAB} before={500} />, root))
  visit(500)
  return visit
}

it('fills a shorter offline reload back to the original lower boundary without overlap', () => {
  const visit = archive()
  answer(500, [user(300, 'middle'), user(400, 'latest')])
  visit(300)
  answer(300, [user(200, 'earlier')])
  visit(500, false)
  visit(500)
  answer(500, [user(400, 'latest')])
  expect(bridgeMock.loadOlderPage).toHaveBeenLastCalledWith(TAB, 400, expect.any(Number), undefined)
  answer(400, [user(200, 'earlier'), user(300, 'middle')])
  for (const text of ['earlier', 'middle', 'latest']) expect(root.textContent!.split(text)).toHaveLength(2)
})

it('says where a row outside the store is, so that the chat can open at it again', () => {
  const visit = archive()
  answer(500, [user(300, 'middle'), user(400, 'latest')])
  visit(300)
  answer(300, [user(200, 'earlier')])
  const at = (top: number) => captureAnchor({ getBoundingClientRect: () => ({ top, bottom: 100 }) }, root)?.anchor
  expect(at(-1)).toMatchObject({ key: 'row-200', span: [200, 500] })
  visit(300, false)
  expect(at(-1)).toMatchObject({ key: 'row-300', span: [300, 500] })
})

it('keeps a visible retry at the original spacer when a gap cannot be read', () => {
  const visit = archive()
  answer(500, [user(300, 'middle'), user(400, 'latest')])
  visit(500, false)
  visit(500)
  answer(500, [user(400, 'latest')])
  act(() => {
    bridgeMock.page(TAB, { beforePos: 400, records: [], unavailable: true })
  })
  act(() => { vi.advanceTimersByTime(1500) })
  expect(bridgeMock.loadOlderPage).toHaveBeenLastCalledWith(TAB, 400, 64, undefined)
  act(() => bridgeMock.page(TAB, { beforePos: 400, records: [], unavailable: true }))
  const retry = root.querySelector<HTMLButtonElement>('[data-cursor="500"] [role="alert"] button')
  expect(retry).not.toBeNull()
  act(() => retry!.click())
  expect(root.querySelector('[data-cursor="500"] [role="status"]')).toBeTruthy()
  expect(bridgeMock.loadOlderPage).toHaveBeenLastCalledWith(TAB, 500, expect.any(Number), undefined)
  answer(500, [user(300, 'middle'), user(400, 'latest')])
  expect(root.textContent).toContain('middle')
})

it('restores the first page to byte zero across multiple short reads', () => {
  const visit = archive()
  const rows = [user(0, 'first'), user(200, 'next'), user(400, 'last')]
  answer(500, rows)
  visit(500, false)
  visit(500)
  answer(500, rows.slice(2))
  answer(400, rows.slice(1, 2))
  expect(bridgeMock.loadOlderPage).toHaveBeenLastCalledWith(TAB, 200, expect.any(Number), undefined)
  answer(200, rows.slice(0, 1))
  expect(root.textContent).toMatch(/first.*next.*last/s)
  expect(root.querySelector('[data-cursor="0"]')).toBeNull()
})

it('does not duplicate the owned part of a mixed result row', () => {
  const visit = archive()
  answer(500, [user(300, [
    { type: 'tool_result', tool_use_id: 'mine', content: 'owned' },
    { type: 'tool_result', tool_use_id: 'outside', content: 'standalone' },
  ])])
  visit(300)
  answer(300, [{ type: 'assistant', uuid: 'mixed', _pos: 200, message: { role: 'assistant',
    content: [{ type: 'tool_use', id: 'mine', name: 'Bash', input: { command: 'example' } }] } }])
  for (const el of root.querySelectorAll<HTMLElement>('.turn-steps-summary[aria-expanded="false"]')) act(() => el.click())
  expect(root.querySelectorAll('.result-header')).toHaveLength(2)
})

it('shows a failed result once across pages and after call eviction and reload', () => {
  const visit = archive()
  const result = user(300, [{ type: 'tool_result', tool_use_id: 'tool', is_error: true, content: 'distinct output' }])
  const call = { type: 'assistant', uuid: 'call', _pos: 200, message: { role: 'assistant',
    content: [{ type: 'tool_use', id: 'tool', name: 'Bash', input: { command: 'example' } }] } }
  answer(500, [result])
  visit(300)
  answer(300, [call])
  const expand = () => act(() => root.querySelector<HTMLElement>('.turn-steps-summary[aria-expanded="false"]')?.click())
  expand()
  expect(root.textContent).toContain('1 failed')
  expect(root.querySelectorAll('.result-header')).toHaveLength(1)
  expect(root.textContent!.split('distinct output')).toHaveLength(2)
  visit(300, false)
  expand()
  expect(root.querySelector('.result-header')).not.toBeNull()
  visit(300)
  answer(300, [call])
  expand()
  expect(root.textContent).toContain('1 failed')
  expect(root.querySelectorAll('.result-header')).toHaveLength(1)
})
