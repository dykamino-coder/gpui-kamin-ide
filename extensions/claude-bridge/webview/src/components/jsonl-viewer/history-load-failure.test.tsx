// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

const bridgeMock = vi.hoisted(() => ({
  setLayout: vi.fn(),
  onJsonlStatus: vi.fn(() => () => {}),
  onOlderPage: vi.fn(() => () => {}),
  requestJsonlReplay: vi.fn(),
  requestOlderPage: vi.fn(),
  reportBoundTab: vi.fn(),
  closeTab: vi.fn(),
}))

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridgeMock }))

import { JsonlViewer } from './JsonlViewer'
import buttonStyles from '../ui/Button.module.css'
import { activeTabId, tabs } from '../../signals/tabs'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { clearTabLoad } from '../../signals/tab-load'

const root = document.createElement('div')
const TAB = 'tab-failed-load'

beforeEach(() => {
  activeTabId.value = null
  tabs.value = []
  jsonlEntriesByTab.value = new Map()
})

afterEach(() => {
  act(() => render(null, root))
  clearTabLoad(TAB)
})

describe('JsonlViewer history-load failure', () => {
  it('offers Retry as the product secondary button, not a bare browser button', () => {
    vi.useFakeTimers()
    tabs.value = [{ id: TAB, label: 'Session', status: 'connected' } as never]
    activeTabId.value = TAB
    act(() => render(<JsonlViewer />, root))
    // No replay answer at all: the viewer's give-up watchdog declares the
    // real failure this state exists for.
    act(() => { vi.advanceTimersByTime(21_000) })
    vi.useRealTimers()

    const alert = root.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('History not loaded')
    const button = alert?.querySelector('button')
    expect(button?.textContent).toContain('Retry')
    expect(button?.classList.contains(buttonStyles.btn)).toBe(true)
    expect(button?.classList.contains(buttonStyles.secondary)).toBe(true)
    expect(button?.classList.contains('btn-secondary')).toBe(false)
  })
})
