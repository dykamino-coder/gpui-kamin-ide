// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { storage } from '@bridge/storage'

const bridgeMock = vi.hoisted(() => ({
  setLayout: vi.fn(),
  onJsonlStatus: vi.fn(() => () => {}),
  onOlderPage: vi.fn(() => () => {}),
  requestJsonlReplay: vi.fn(),
  requestOlderPage: vi.fn(),
  reportBoundTab: vi.fn(),
}))

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridgeMock }))

import { FilteredEmptyState } from './FilteredEmptyState'
import { JsonlViewer } from './JsonlViewer'
import { activeTabId, tabs } from '../../signals/tabs'
import { appendJsonlEntries, clearJsonlEntries, jsonlEntriesByTab } from '../../signals/jsonl'
import { hideSystemLines, resetHideSystemLinesState } from '../../signals/system-lines'
import type { JsonlEntryData } from '../../types/jsonl'

const root = document.createElement('div')

beforeEach(() => {
  storage.clear()
  resetHideSystemLinesState()
  bridgeMock.setLayout.mockClear()
  activeTabId.value = null
  tabs.value = []
  jsonlEntriesByTab.value = new Map()
  clearJsonlEntries('tab-only-sys')
  clearJsonlEntries('tab-empty')
})

afterEach(() => {
  act(() => render(null, root))
})

describe('FilteredEmptyState', () => {
  it('shows hidden-lines notice with Show action when hiddenCount > 0', () => {
    const onShow = vi.fn()
    act(() => render(<FilteredEmptyState hiddenCount={3} onShow={onShow} />, root))

    expect(root.textContent).toContain('3 system lines hidden')
    expect(root.textContent).not.toContain('Session Log')
    const btn = root.querySelector('button')!
    expect(btn.textContent).toBe('Show')
    act(() => btn.click())
    expect(onShow).toHaveBeenCalledOnce()
  })

  it('uses singular wording for 1 hidden system line', () => {
    act(() => render(<FilteredEmptyState hiddenCount={1} onShow={() => {}} />, root))
    expect(root.textContent).toContain('1 system line hidden')
  })

  it('shows original Session Log empty state when no system lines are hidden', () => {
    act(() => render(<FilteredEmptyState hiddenCount={0} onShow={() => {}} />, root))

    expect(root.textContent).toContain('Session Log')
    expect(root.textContent).toContain('Messages and tool calls will appear here as the conversation flows')
    expect(root.querySelector('button')).toBeNull()
  })
})

describe('JsonlViewer filtered-empty state', () => {
  it('shows hidden notice instead of Session Log when all entries are hidden and reveals them on Show click', () => {
    const hookRow = (uuid: string, ord: number): JsonlEntryData =>
      ({
        type: 'system',
        subtype: 'hook_summary',
        uuid,
        _ord: ord,
        engine: 'antigravity',
        hookSummary: [{ kind: 'session-end', event: 'SessionEnd', source: 'user', reason: 'timeout' }],
        content: '1 SessionEnd hook did not finish on antigravity.',
      }) as unknown as JsonlEntryData

    tabs.value = [{ id: 'tab-only-sys', label: 'Session', status: 'connected' } as never]
    activeTabId.value = 'tab-only-sys'
    appendJsonlEntries('tab-only-sys', [hookRow('h1', 1), hookRow('h2', 2)])

    act(() => render(<JsonlViewer />, root))

    expect(hideSystemLines.value).toBe(true)
    expect(root.textContent).toContain('2 system lines hidden')
    expect(root.textContent).not.toContain('Session Log')

    const showBtn = root.querySelector('button')!
    expect(showBtn.textContent).toBe('Show')
    act(() => showBtn.click())

    expect(hideSystemLines.value).toBe(false)
    expect(bridgeMock.setLayout).toHaveBeenCalledWith({ hideSystemLines: false })
    expect(root.querySelectorAll('details.hook-summary')).toHaveLength(2)
  })

  it('keeps the original Session Log empty state when a segment has only non-rendering rows', () => {
    tabs.value = [{ id: 'tab-empty', label: 'Empty', status: 'connected' } as never]
    activeTabId.value = 'tab-empty'
    appendJsonlEntries('tab-empty', [{ type: 'system', subtype: 'turn_duration', uuid: 'td1', _ord: 1 } as never])

    act(() => render(<JsonlViewer />, root))

    expect(root.textContent).toContain('Session Log')
    expect(root.textContent).not.toContain('system line')
    expect(root.querySelector('button')).toBeNull()
  })
})
