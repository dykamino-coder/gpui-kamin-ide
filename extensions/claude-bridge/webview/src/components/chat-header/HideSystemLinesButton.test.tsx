// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { storage } from '@bridge/storage'

const bridgeMock = vi.hoisted(() => ({
  setLayout: vi.fn(),
  commandAction: vi.fn(),
  onCommandsSnapshot: vi.fn(() => () => {}),
  onJsonlDownloadProgress: vi.fn(() => () => {}),
  downloadJsonl: vi.fn(),
  regenerateTitle: vi.fn(),
  reconnectTab: vi.fn(),
  disconnectTab: vi.fn(),
}))

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridgeMock }))

import { HideSystemLinesButton } from './HideSystemLinesButton'
import { ChatHeaderStrip } from './ChatHeaderStrip'
import { activeTabId, tabs } from '../../signals/tabs'
import { hideSystemLines, resetHideSystemLinesState } from '../../signals/system-lines'

const root = document.createElement('div')

beforeEach(() => {
  storage.clear()
  resetHideSystemLinesState()
  bridgeMock.setLayout.mockClear()
  activeTabId.value = null
  tabs.value = []
})

afterEach(() => {
  act(() => render(null, root))
})

describe('HideSystemLinesButton', () => {
  it('renders funnel icon, accent styling, aria-pressed=true, and hidden count when hiding is on', () => {
    act(() => render(<HideSystemLinesButton hidden={true} hiddenCount={7} />, root))

    const btn = root.querySelector('button')!
    const icon = btn.querySelector('i')!
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(btn.getAttribute('data-tooltip')).toBe('System lines hidden (7) — show all')
    expect(btn.getAttribute('aria-label')).toBe('System lines hidden (7) — show all')
    expect(icon.className).toBe('fas fa-filter')
    expect(btn.className).toContain('header-btn')
    expect(btn.className).toContain('active')
    expect(btn.className).toContain('withCount')
    expect(btn.querySelector('span')?.textContent).toBe('7')
  })

  it('omits the count badge when hidden count is 0 while keeping tooltip count', () => {
    act(() => render(<HideSystemLinesButton hidden={true} hiddenCount={0} />, root))

    const btn = root.querySelector('button')!
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(btn.getAttribute('data-tooltip')).toBe('System lines hidden (0) — show all')
    expect(btn.querySelector('i')?.className).toBe('fas fa-filter')
    expect(btn.querySelector('span')).toBeNull()
    expect(btn.className).not.toContain('withCount')
  })

  it('renders list icon, default button styling, aria-pressed=false, and no count when showing all', () => {
    act(() => render(<HideSystemLinesButton hidden={false} hiddenCount={12} />, root))

    const btn = root.querySelector('button')!
    const icon = btn.querySelector('i')!
    expect(btn.getAttribute('aria-pressed')).toBe('false')
    expect(btn.getAttribute('data-tooltip')).toBe('Showing all lines — hide system lines')
    expect(btn.getAttribute('aria-label')).toBe('Showing all lines — hide system lines')
    expect(icon.className).toBe('fas fa-list')
    expect(btn.className).toContain('header-btn')
    expect(btn.className).not.toContain('active')
    expect(btn.querySelector('span')).toBeNull()
  })

  it('toggles client-wide signal and persists via bridge.setLayout on click', () => {
    expect(hideSystemLines.value).toBe(true)
    act(() => render(<HideSystemLinesButton hiddenCount={3} />, root))

    const btn = root.querySelector('button')!
    expect(btn.getAttribute('aria-pressed')).toBe('true')

    act(() => btn.click())
    expect(hideSystemLines.value).toBe(false)
    expect(bridgeMock.setLayout).toHaveBeenCalledWith({ hideSystemLines: false })
    expect(root.querySelector('button')?.getAttribute('aria-pressed')).toBe('false')
    expect(root.querySelector('i')?.className).toBe('fas fa-list')

    act(() => root.querySelector('button')!.click())
    expect(hideSystemLines.value).toBe(true)
    expect(bridgeMock.setLayout).toHaveBeenCalledWith({ hideSystemLines: true })
    expect(root.querySelector('i')?.className).toBe('fas fa-filter')
  })

  it('orders header-btn-group buttons correctly when connected and disconnected', () => {
    const tooltips = () =>
      Array.from(root.querySelectorAll('.header-btn-group button.header-btn')).map((b) =>
        b.getAttribute('data-tooltip'),
      )

    tabs.value = [{ id: 't1', label: 'Session 1', status: 'connected' } as never]
    activeTabId.value = 't1'
    act(() => render(<ChatHeaderStrip />, root))

    expect(tooltips()).toEqual([
      'System lines hidden (0) — show all',
      'Background tasks',
      'Save session diagnostic (#78)',
      'Download session log',
      'Auto-rename from chat',
      'Memory: renderer heap + retained chat entries',
      'Reconnect session',
      'Disconnect session',
    ])

    tabs.value = [{ id: 't1', label: 'Session 1', status: 'disconnected' } as never]
    act(() => render(<ChatHeaderStrip />, root))

    expect(tooltips()).toEqual([
      'System lines hidden (0) — show all',
      'Background tasks',
      'Save session diagnostic (#78)',
      'Download session log',
      'Memory: renderer heap + retained chat entries',
      'Reconnect session',
    ])
  })
})
