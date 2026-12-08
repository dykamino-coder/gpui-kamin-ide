// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

const bridgeMock = vi.hoisted(() => {
  const statusListeners: Array<(tabId: string, status: unknown) => void> = []
  return {
    statusListeners,
    setLayout: vi.fn(),
    onJsonlStatus: vi.fn((fn: (tabId: string, status: unknown) => void) => {
      statusListeners.push(fn)
      return () => { statusListeners.splice(statusListeners.indexOf(fn), 1) }
    }),
    onOlderPage: vi.fn(() => () => {}),
    requestJsonlReplay: vi.fn(),
    requestOlderPage: vi.fn(),
    reportBoundTab: vi.fn(),
    closeTab: vi.fn(),
    warmSession: vi.fn(),
    reconnectTab: vi.fn(),
  }
})

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridgeMock }))

import { JsonlViewer } from './JsonlViewer'
import buttonStyles from '../ui/Button.module.css'
import { activeTabId, tabs } from '../../signals/tabs'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { clearTabLoad } from '../../signals/tab-load'

const root = document.createElement('div')
const TAB = 'tab-failed-load'

function hostSays(status: unknown): void {
  act(() => { for (const fn of [...bridgeMock.statusListeners]) fn(TAB, status) })
}

beforeEach(() => {
  activeTabId.value = null
  tabs.value = []
  jsonlEntriesByTab.value = new Map()
  bridgeMock.warmSession.mockClear()
  bridgeMock.reconnectTab.mockClear()
  bridgeMock.requestJsonlReplay.mockClear()
})

afterEach(() => {
  act(() => render(null, root))
  clearTabLoad(TAB)
  vi.useRealTimers()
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

describe('JsonlViewer: an offline chat whose history is on the server', () => {
  it.each([
    { dormant: true, connects: 'warmSession' as const },
    { dormant: false, connects: 'reconnectTab' as const },
  ])('says so, never times out into Retry, and its action connects the chat (%j)', ({ dormant, connects }) => {
    vi.useFakeTimers()
    tabs.value = [{ id: TAB, label: 'Session', status: 'disconnected', dormant } as never]
    activeTabId.value = TAB
    act(() => render(<JsonlViewer />, root))
    hostSays({ status: 'offline', historyOffline: true })
    act(() => { vi.advanceTimersByTime(21_000) })

    expect(root.querySelector('[role="alert"]')).toBeNull()
    const state = root.querySelector('[role="status"]')
    expect(state?.textContent).toContain('History not loaded yet')
    expect(state?.textContent).toContain('on the Bridge server')
    const button = state?.querySelector('button')
    expect(button?.textContent).toContain('Load history')

    act(() => button?.click())
    expect(bridgeMock[connects]).toHaveBeenCalledExactlyOnceWith(TAB)
    // Asking the host again could only get the same answer.
    expect(bridgeMock.requestJsonlReplay).toHaveBeenCalledTimes(1)
  })
})
