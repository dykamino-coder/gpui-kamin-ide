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

import { ChatHeaderStrip } from './ChatHeaderStrip'
import { activeTabId, tabs } from '../../signals/tabs'
import { answerConfirm, confirmRequest } from '../../signals/confirm'

const root = document.createElement('div')

beforeEach(() => {
  storage.clear()
  activeTabId.value = null
  tabs.value = []
})

afterEach(() => {
  act(() => render(null, root))
})

describe('ChatHeaderStrip', () => {
  it('shows the cause while retrying with cached history and clears it on recovery', () => {
    const retry = { id: 't1', label: 'Cached chat', status: 'connecting', transportFailure: 'refused',
      error: 'ws://hidden:secret@host', retryAttempt: 3, nextRetryAt: Date.now() + 10000 }
    tabs.value = [retry as never]
    activeTabId.value = 't1'
    act(() => render(<ChatHeaderStrip />, root))
    const button = () => root.querySelector<HTMLButtonElement>('.header-btn-group button')!
    const trigger = root.querySelector('.chat-controls .session-title')!
    expect(trigger.getAttribute('aria-label')).toBe('Cached chat')
    expect(trigger.getAttribute('data-tooltip')).toBe('Cached chat')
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

  it('calls the chat as the tab of the program does, also when the CLI gave it another title', () => {
    tabs.value = [{ id: 't1', label: '#1', name: 'Session 1', folderName: 'shop', status: 'connected' } as never]
    activeTabId.value = 't1'
    act(() => render(<ChatHeaderStrip />, root))
    const name = () => root.querySelector('.session-title')!.getAttribute('aria-label')
    expect(name()).toBe('Session 1')
    // The person's own name stays over the title of the CLI, as in the tab.
    act(() => { tabs.value = [{ id: 't1', label: '#1', name: 'Harbour', sessionTitle: 'Fix prices', folderName: 'shop', status: 'connected' } as never] })
    expect(name()).toBe('Harbour')
  })

  it('replaces a scrolled session menu with tasks below the header and returns focus on close', async () => {
    document.body.append(root)
    try {
      tabs.value = [{ id: 't1', label: 'Chat', status: 'connected' } as never]
      activeTabId.value = 't1'
      act(() => render(<ChatHeaderStrip />, root))
      const header = root.querySelector<HTMLElement>('.chat-header')!
      const title = header.querySelector<HTMLButtonElement>('.session-title')!
      const menu = header.querySelector<HTMLElement>('.session-actions')!
      vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 661, 380))
      vi.spyOn(header, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 661, 56))
      await act(async () => title.click())
      expect(menu.style.getPropertyValue('--chat-popup-room')).toBe('324px')
      menu.scrollTop = 100
      const tasks = menu.querySelector<HTMLButtonElement>('.commands-toggle')!
      await act(async () => tasks.click())
      expect(menu.hidden).toBe(true)
      expect(title.getAttribute('aria-expanded')).toBe('false')
      const dialog = header.querySelector<HTMLElement>(':scope > [role=dialog]')!
      expect(dialog.style.getPropertyValue('--chat-popup-room')).toBe('324px')
      expect(dialog.contains(document.activeElement)).toBe(true)
      act(() => dialog.querySelector<HTMLButtonElement>('[aria-label="Close background tasks"]')!.click())
      expect(header.querySelector('[role=dialog]')).toBeNull()
      expect(document.activeElement).toBe(title)
    } finally { vi.restoreAllMocks(); root.remove() }
  })

  it('copies the ID of the open conversation and says so', async () => {
    document.body.append(root)
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    try {
      tabs.value = [{ id: 't1', label: 'New chat', status: 'connected' } as never]
      activeTabId.value = 't1'
      act(() => render(<ChatHeaderStrip />, root))
      const item = () => root.querySelector<HTMLButtonElement>('.copy-id')
      expect(item()).toBeNull()
      act(() => { tabs.value = [{ id: 't1', label: 'Chat', status: 'connected', conversationId: 'conv-1' } as never] })
      expect(item()!.textContent).toBe('Copy conversation ID')
      item()!.focus()
      await act(async () => item()!.click())
      expect(writeText).toHaveBeenCalledWith('conv-1')
      await expect.poll(() => item()!.dataset.copied).toBe('Copied')
    } finally { vi.unstubAllGlobals(); root.remove() }
  })

  it('shows the failure itself on the problem disc', () => {
    tabs.value = [{ id: 't1', status: 'error', error: 'Account expired' } as never]
    activeTabId.value = 't1'
    act(() => render(<ChatHeaderStrip />, root))
    const disc = root.querySelector('.connection-problem')!
    expect(disc.getAttribute('data-tooltip')).toBe('Account expired')
    expect(disc.querySelector('svg')).not.toBeNull()
  })

  it('keeps reconnect beside the title and confirms before deleting', async () => {
    tabs.value = [{ id: 't1', label: 'Session 1', status: 'connected' } as never]
    activeTabId.value = 't1'
    act(() => render(<ChatHeaderStrip />, root))
    const controls = () => Array.from(root.querySelectorAll('.header-btn-group button'), b => b.getAttribute('data-tooltip'))
    expect(controls()).toEqual(['Reconnect session'])
    const trigger = root.querySelector<HTMLButtonElement>('.session-title')!
    const panel = root.querySelector<HTMLElement>('.session-actions')!
    expect(panel.hidden).toBe(true)
    await act(async () => trigger.click())
    await act(async () => { await Promise.resolve() })
    expect(panel.hidden).toBe(false)
    expect(panel.querySelector<HTMLButtonElement>('.delete-session')!.disabled).toBe(false)
    expect(Array.from(panel.querySelectorAll('button'), b => b.textContent)).toEqual([
      'Expand all stepsCtrl+Shift+E', 'Show system lines', 'Pin session', 'Auto-rename from chat', 'Disconnect',
      'Download session log', 'Save session diagnostic', 'Open in', 'Background tasks',
      'Memory usage', 'Chat statistics', 'Delete session',
    ])
    const filter = panel.querySelector<HTMLButtonElement>('button:has(.fa-filter)')!
    expect(filter.getAttribute('aria-pressed')).toBe('false')
    await act(async () => filter.click())
    expect(filter.getAttribute('aria-pressed')).toBe('true')
    await act(async () => filter.click())
    expect(filter.getAttribute('aria-pressed')).toBe('false')
    await act(async () => panel.querySelector<HTMLButtonElement>('.delete-session')!.click())
    expect(confirmRequest.value?.title).toBe('Delete session?')
    await act(async () => answerConfirm(false))
    expect(bridgeMock.invoke).not.toHaveBeenCalledWith('session:menu', 't1', 'delete')
    act(() => { tabs.value = [{ id: 't1', label: 'Session 1', status: 'disconnected' } as never] })
    expect(controls()).toEqual(['Reconnect session'])
    const disconnect = panel.querySelector<HTMLButtonElement>('button:has([data-icon=debug-disconnect])')!
    expect(disconnect.disabled).toBe(true)
    act(() => { tabs.value = [{ id: 't1', status: 'connected' } as never] })
    expect(disconnect.disabled).toBe(false)
    await act(async () => trigger.click())
    await act(async () => disconnect.click())
    expect(bridgeMock.disconnectTab).toHaveBeenCalledWith('t1')
    expect(panel.hidden).toBe(true)
  })
})
