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

import { showSystemLines } from '../../signals/turn-steps'
import { JsonlViewer } from './JsonlViewer'
import { activeTabId, tabs } from '../../signals/tabs'
import { appendJsonlEntries, clearJsonlEntries, jsonlEntriesByTab } from '../../signals/jsonl'
import type { JsonlEntryData } from '../../types/jsonl'

const root = document.createElement('div')

beforeEach(() => {
  storage.clear()
  activeTabId.value = null
  tabs.value = []
  jsonlEntriesByTab.value = new Map()
  clearJsonlEntries('tab-only-sys')
  clearJsonlEntries('tab-empty')
})

afterEach(() => {
  act(() => render(null, root))
  showSystemLines.value = false
})

describe('a chat with service records only', () => {
  it('keeps six automatic skill reloads out of both views and shows a manual one', () => {
    tabs.value = [{ id: 'tab-empty', label: 'Empty', status: 'connected' } as never]
    activeTabId.value = 'tab-empty'
    const pair = (n: number, bridgeMaintenance: boolean) => [
      '<command-name>/reload-skills</command-name>',
      '<local-command-stdout>Reloaded skills: 8 skills available</local-command-stdout>',
    ].map((content, i) => ({
      type: 'system', subtype: 'local_command', uuid: 'row-' + (2 * n + i), _ord: 2 * n + i,
      content, bridgeMaintenance, timestamp: new Date(1000 * n).toISOString(),
    } as JsonlEntryData))
    appendJsonlEntries('tab-empty', Array.from({ length: 6 }, (_, i) => pair(i + 1, true)).flat())
    act(() => render(<JsonlViewer />, root))
    expect(root.textContent).toBe('No messages yet.')
    act(() => { showSystemLines.value = true })
    expect(root.textContent).toBe('No messages yet.')
    act(() => { appendJsonlEntries('tab-empty', pair(7, false)) })
    expect(root.textContent).toMatch(/skills/i)
    act(() => { showSystemLines.value = false })
    expect(root.textContent).toContain('Skills reloaded')
    expect(root.textContent).not.toContain('notices')
  })

  it('keeps service-only history in one expandable step block', () => {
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

    expect(root.textContent).toContain('2 notices')
    expect(root.textContent).not.toContain('No messages yet.')

    act(() => { showSystemLines.value = true })
    expect(root.querySelector('.turn-steps-summary')).toBeNull()
    expect(root.textContent).toContain('SessionEnd hook did not finish')
    act(() => { showSystemLines.value = false })
    expect(root.textContent).not.toContain('SessionEnd hook did not finish')

    const showBtn = root.querySelector<HTMLButtonElement>('.turn-steps-summary')!
    act(() => showBtn.click())

    expect(root.querySelectorAll('.service-entry')).toHaveLength(2)
    expect(root.querySelector('details.service-entry')).toBeNull()
    expect(root.textContent).toContain('SessionEnd hook did not finish')
  })

  it('keeps the empty status when a segment has only non-rendering rows', () => {
    tabs.value = [{ id: 'tab-empty', label: 'Empty', status: 'connected' } as never]
    activeTabId.value = 'tab-empty'
    appendJsonlEntries('tab-empty', [{ type: 'system', subtype: 'turn_duration', uuid: 'td1', _ord: 1 } as never])

    act(() => render(<JsonlViewer />, root))

    expect(root.textContent).toBe('No messages yet.')
    expect(root.textContent).not.toContain('system line')
    expect(root.querySelector('button')).toBeNull()
  })
})
