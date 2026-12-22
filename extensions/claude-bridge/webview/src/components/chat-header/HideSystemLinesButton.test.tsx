// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { storage } from '@bridge/storage'

const bridgeMock = vi.hoisted(() => ({
  invoke: vi.fn(async () => ({ ok: true, pinned: false, hasFolder: true })),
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
  it('renders inactive filter icon without count and "Show system lines" tooltip when hiding is active', () => {
    act(() => render(<HideSystemLinesButton hidden={true} />, root))

    const btn = root.querySelector('button')!
    const icon = btn.querySelector('i')!
    expect(btn.getAttribute('aria-pressed')).toBe('false')
    expect(btn.getAttribute('data-tooltip')).toBe('Show system lines')
    expect(btn.getAttribute('aria-label')).toBe('Show system lines')
    expect(icon.className).toBe('fas fa-filter')
    expect(btn.className).toContain('header-btn')
    expect(btn.className).not.toContain('active')
    expect(btn.querySelector('span')).toBeNull()
    expect(btn.textContent).toBe(btn.getAttribute('aria-label'))
  })

  it('keeps the same filter icon with active styling and "Hide system lines" tooltip when hiding is inactive', () => {
    act(() => render(<HideSystemLinesButton hidden={false} />, root))

    const btn = root.querySelector('button')!
    const icon = btn.querySelector('i')!
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(btn.getAttribute('data-tooltip')).toBe('Hide system lines')
    expect(btn.getAttribute('aria-label')).toBe('Hide system lines')
    expect(icon.className).toBe('fas fa-filter')
    expect(btn.className).toContain('header-btn')
    expect(btn.className).toContain('active')
    expect(btn.querySelector('span')).toBeNull()
    expect(btn.textContent).toBe(btn.getAttribute('aria-label'))
  })

  it('toggles active highlight, tooltip, and client-wide signal on click without changing the icon', () => {
    expect(hideSystemLines.value).toBe(true)
    act(() => render(<HideSystemLinesButton />, root))

    const btn = root.querySelector('button')!
    expect(btn.getAttribute('aria-pressed')).toBe('false')
    expect(btn.className).not.toContain('active')
    expect(btn.querySelector('i')?.className).toBe('fas fa-filter')

    act(() => btn.click())
    expect(hideSystemLines.value).toBe(false)
    expect(bridgeMock.setLayout).toHaveBeenCalledWith({ hideSystemLines: false })
    const btnOn = root.querySelector('button')!
    expect(btnOn.getAttribute('aria-pressed')).toBe('true')
    expect(btnOn.getAttribute('data-tooltip')).toBe('Hide system lines')
    expect(btnOn.className).toContain('active')
    expect(btnOn.querySelector('i')?.className).toBe('fas fa-filter')

    act(() => btnOn.click())
    expect(hideSystemLines.value).toBe(true)
    expect(bridgeMock.setLayout).toHaveBeenCalledWith({ hideSystemLines: true })
    const btnOff = root.querySelector('button')!
    expect(btnOff.getAttribute('aria-pressed')).toBe('false')
    expect(btnOff.getAttribute('data-tooltip')).toBe('Show system lines')
    expect(btnOff.className).not.toContain('active')
    expect(btnOff.querySelector('i')?.className).toBe('fas fa-filter')
  })

  it('shows the cause while retrying with cached history and clears it on recovery', () => {
    const retry = { id: 't1', label: 'Cached chat', status: 'connecting', transportFailure: 'refused',
      error: 'ws://hidden:secret@host', retryAttempt: 3, nextRetryAt: Date.now() + 10000 }
    tabs.value = [retry as never]
    activeTabId.value = 't1'
    act(() => render(<ChatHeaderStrip />, root))
    const button = () => root.querySelector<HTMLButtonElement>('.header-btn-group button')!
    expect(button().textContent).toContain('Refused')
    expect(button().getAttribute('aria-label')).toContain('Reconnect')
    act(() => button().click())
    expect(bridgeMock.reconnectTab).toHaveBeenCalledWith('t1')
    act(() => { tabs.value = [{ ...retry, nextRetryAt: undefined } as never] })
    expect(button().textContent).toContain('Refused')
    expect(root.innerHTML).not.toContain('secret')
    act(() => { tabs.value = [{ ...retry, refusal: 'session-limit' } as never] })
    expect(button().textContent).toContain('Session limit')
    act(() => { tabs.value = [{ ...retry, status: 'connected', error: undefined } as never] })
    expect(button().textContent).toBe('')
    expect(button().getAttribute('aria-label')).toBe('Reconnect session')
  })

  it('keeps connection controls outside the title dropdown and confirms before deleting', async () => {
    tabs.value = [{ id: 't1', label: 'Session 1', status: 'connected' } as never]
    activeTabId.value = 't1'
    act(() => render(<ChatHeaderStrip />, root))
    const controls = () => Array.from(root.querySelectorAll('.header-btn-group button'), b => b.getAttribute('data-tooltip'))
    expect(controls()).toEqual(['Reconnect session', 'Disconnect session'])
    const trigger = root.querySelector<HTMLButtonElement>('.session-title')!
    const panel = root.querySelector<HTMLElement>('.session-actions')!
    expect(panel.hidden).toBe(true)
    await act(async () => trigger.click())
    await act(async () => { await Promise.resolve() })
    expect(panel.hidden).toBe(false)
    expect(panel.querySelector<HTMLButtonElement>('.delete-session')!.disabled).toBe(false)
    expect(Array.from(panel.querySelectorAll('button'), b => b.textContent)).toEqual([
      'Expand all stepsCtrl+Shift+E', 'Show system lines', 'Pin session', 'Auto-rename from chat',
      'Download session log', 'Save session diagnostic', 'Open in', 'Background tasks', 'Memory usage', 'Chat statistics', 'Delete session',
    ])
    const confirm = vi.fn(async () => false)
    vi.stubGlobal('__showConfirmModal', confirm)
    try {
      await act(async () => panel.querySelector<HTMLButtonElement>('.delete-session')!.click())
      expect(confirm).toHaveBeenCalledOnce()
      expect(bridgeMock.invoke).not.toHaveBeenCalledWith('session:menu', 't1', 'delete')
    } finally { vi.unstubAllGlobals() }
    act(() => { tabs.value = [{ id: 't1', label: 'Session 1', status: 'disconnected' } as never] })
    expect(controls()).toEqual(['Reconnect session'])
    expect(panel.textContent).not.toContain('Auto-rename')
  })
})
