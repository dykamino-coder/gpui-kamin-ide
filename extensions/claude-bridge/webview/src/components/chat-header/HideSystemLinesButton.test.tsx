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
  it('renders highlighted filter icon without count and "Show system lines" tooltip when hiding is active', () => {
    act(() => render(<HideSystemLinesButton hidden={true} />, root))

    const btn = root.querySelector('button')!
    const icon = btn.querySelector('i')!
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(btn.getAttribute('data-tooltip')).toBe('Show system lines')
    expect(btn.getAttribute('aria-label')).toBe('Show system lines')
    expect(icon.className).toBe('fas fa-filter')
    expect(btn.className).toContain('header-btn')
    expect(btn.className).toContain('active')
    expect(btn.querySelector('span')).toBeNull()
    expect(btn.textContent).toBe('')
  })

  it('keeps the same filter icon with default styling and "Hide system lines" tooltip when hiding is inactive', () => {
    act(() => render(<HideSystemLinesButton hidden={false} />, root))

    const btn = root.querySelector('button')!
    const icon = btn.querySelector('i')!
    expect(btn.getAttribute('aria-pressed')).toBe('false')
    expect(btn.getAttribute('data-tooltip')).toBe('Hide system lines')
    expect(btn.getAttribute('aria-label')).toBe('Hide system lines')
    expect(icon.className).toBe('fas fa-filter')
    expect(btn.className).toContain('header-btn')
    expect(btn.className).not.toContain('active')
    expect(btn.querySelector('span')).toBeNull()
    expect(btn.textContent).toBe('')
  })

  it('toggles active highlight, tooltip, and client-wide signal on click without changing the icon', () => {
    expect(hideSystemLines.value).toBe(true)
    act(() => render(<HideSystemLinesButton />, root))

    const btn = root.querySelector('button')!
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(btn.className).toContain('active')
    expect(btn.querySelector('i')?.className).toBe('fas fa-filter')

    act(() => btn.click())
    expect(hideSystemLines.value).toBe(false)
    expect(bridgeMock.setLayout).toHaveBeenCalledWith({ hideSystemLines: false })
    const btnOff = root.querySelector('button')!
    expect(btnOff.getAttribute('aria-pressed')).toBe('false')
    expect(btnOff.getAttribute('data-tooltip')).toBe('Hide system lines')
    expect(btnOff.className).not.toContain('active')
    expect(btnOff.querySelector('i')?.className).toBe('fas fa-filter')

    act(() => btnOff.click())
    expect(hideSystemLines.value).toBe(true)
    expect(bridgeMock.setLayout).toHaveBeenCalledWith({ hideSystemLines: true })
    const btnOn = root.querySelector('button')!
    expect(btnOn.getAttribute('aria-pressed')).toBe('true')
    expect(btnOn.getAttribute('data-tooltip')).toBe('Show system lines')
    expect(btnOn.className).toContain('active')
    expect(btnOn.querySelector('i')?.className).toBe('fas fa-filter')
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
      'Expand all steps (Ctrl+Shift+E)',
      'Show system lines',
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
      'Expand all steps (Ctrl+Shift+E)',
      'Show system lines',
      'Background tasks',
      'Save session diagnostic (#78)',
      'Download session log',
      'Memory: renderer heap + retained chat entries',
      'Reconnect session',
    ])
  })
})
