// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionSidebar } from './SessionSidebar'
import { CommandPalette } from './CommandPalette'
import { savedSessionsSignal } from '../../signals/saved-sessions'
import { tabs, activeTabId } from '../../signals/tabs'
import { shellState } from './state'
import type { SavedSession } from '@kamin/bridge-contracts/types'

let root: HTMLDivElement

beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  tabs.value = []
  activeTabId.value = null
  shellState.value = { ...shellState.value, expandedProjects: ['/project'] }
})

afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  delete (window as any).kaminBridge
})

const saved = (conversationId: string, label: string): SavedSession =>
  ({ conversationId, cwd: '/project', folderName: 'project', label, model: 'default', lastActivity: '2026-12-06T10:00:00Z', engine: 'claude' })

describe('SessionSidebar when the host announces a change of the list', () => {
  it('shows a chat saved after the page loaded, and not one that is being deleted', async () => {
    let list = [saved('old', 'Old chat')]
    let changed = () => {}
    let done = (_: { ok: boolean }) => {}
    savedSessionsSignal.value = []
    ;(window as any).kaminBridge = {
      getSavedSessions: vi.fn(async () => list),
      onSavedSessionsChanged: (callback: () => void) => { changed = callback; return () => {} },
      deleteSessionData: () => new Promise(resolve => { done = resolve }),
      removeSavedSession: vi.fn(async (id: string) => { list = list.filter(one => one.conversationId !== id) }),
      getConfig: vi.fn(async () => ({})),
    }
    await act(async () => render(<SessionSidebar />, root))
    list = [saved('new', 'New chat'), ...list]
    await act(async () => { changed() })
    expect(root.textContent).toContain('New chat')

    const row = [...root.querySelectorAll('.ws-session-row, .ws-row')].find(one => one.textContent?.includes('Old chat'))!
    await act(async () => { (row.querySelector('.ws-row-delete') ?? row.parentElement!.querySelector('.ws-row-delete') as HTMLElement as any).click() })
    await act(async () => { [...root.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent === 'Delete')!.click() })
    await act(async () => { changed() })
    expect(root.textContent).not.toContain('Old chat')
    await act(async () => { done({ ok: false }); await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(root.textContent).toContain('Old chat')
  })
})

it('shows the newest past chats of a project, and the older ones on request', async () => {
  const at = (i: number) => new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString()
  savedSessionsSignal.value = []
  ;(window as any).kaminBridge = { getSavedSessions: vi.fn(async () => Array.from({ length: 47 }, (_, i) => ({ ...saved(`c${i}`, `Chat ${i}`), lastActivity: at(i) }))) }
  await act(async () => render(<SessionSidebar />, root))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const shown = () => [...root.querySelectorAll('.ws-saved .ws-session-open > span:first-of-type')].map(row => row.textContent)
  const more = () => root.querySelector<HTMLButtonElement>('.ws-more')
  expect([shown().length, shown()[0], more()?.textContent]).toEqual([20, 'Chat 46', 'Show 20 more 27 left'])
  await act(() => more()!.click())
  await act(() => more()!.click())
  expect([shown().length, shown().at(-1), more()]).toEqual([47, 'Chat 0', null])
})

describe('SessionSidebar saved conversation deletion', () => {
  it.each([[3, 0, 1], [3, 1, 2], [3, 2, 1], [1, 0, -1]])(
    'holds focus across shortcuts and deletion of row %i/%i', async (count, index, next) => {
      savedSessionsSignal.value = Array.from({ length: count }, (_, i) => saved(String(i), 'Chat ' + i))
      ;(window as any).kaminBridge = { removeSavedSession: vi.fn() }
      await act(() => render(<><CommandPalette commands={[]} /><SessionSidebar /></>, root))
      const outside = root.querySelector<HTMLElement>('.ws-project-header')!
      const neighbour = root.querySelectorAll('.ws-session-open')[next]
      act(() => root.querySelectorAll<HTMLButtonElement>('.ws-row-delete')[index].click())
      const [cancel, confirm] = root.querySelectorAll<HTMLButtonElement>('[role=dialog] button')
      outside.focus()
      expect(document.activeElement).toBe(cancel)
      act(() => { cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, shiftKey: true, bubbles: true })) })
      expect(root.querySelectorAll('[role=dialog]')).toHaveLength(1)
      for (let i = 0; i < 20; i++) {
        for (const shiftKey of [true, false]) {
          document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true }))
          expect(document.activeElement).toBe(shiftKey ? confirm : cancel)
        }
      }
      await act(async () => confirm.click())
      expect(document.activeElement).toBe(neighbour ?? root.querySelector('.ws-section-label'))
    },
  )
  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: confirms and deletes saved conversation via session:delete-data',
    async (engine) => {
      const saved: SavedSession = {
        conversationId: `conv-${engine}`,
        cwd: '/project',
        folderName: 'project',
        label: `Saved ${engine} chat`,
        model: 'default',
        lastActivity: '2026-12-06T10:00:00Z',
        engine,
      }
      savedSessionsSignal.value = [saved]
      const deleteSessionData = vi.fn(async () => ({ ok: true }))
      const removeSavedSession = vi.fn(async () => {})
      ;(window as any).kaminBridge = {
        getSavedSessions: vi.fn(async () => savedSessionsSignal.peek()),
        deleteSessionData,
        removeSavedSession,
        getConfig: vi.fn(async () => ({})),
      }

      await act(() => render(<SessionSidebar />, root))
      const deleteBtn = root.querySelector<HTMLButtonElement>('.ws-row-delete')
      expect(deleteBtn).not.toBeNull()

      // Clicking trash opens confirmation dialog, moves focus into dialog, and Escape closes it.
      await act(() => {
        deleteBtn!.click()
      })
      const dialog = root.querySelector('[role="dialog"]')
      expect(dialog?.textContent).toContain(`Saved ${engine} chat`)
      const cancelBtn = Array.from(dialog!.querySelectorAll('button')).find((b) => b.textContent === 'Cancel')!
      expect(document.activeElement).toBe(cancelBtn)
      expect(deleteBtn!.hasAttribute('data-delete-opener')).toBe(true)
      await act(() => {
        dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }))
      })
      expect(root.querySelector('[role="dialog"]')).toBeNull()
      expect(document.activeElement).toBe(deleteBtn)
      expect(deleteBtn!.hasAttribute('data-delete-opener')).toBe(false)
      expect(deleteSessionData).not.toHaveBeenCalled()

      // Confirming Delete calls bridge.deleteSessionData (session:delete-data) and removeSavedSession.
      await act(() => {
        root.querySelector<HTMLButtonElement>('.ws-row-delete')!.click()
      })
      const confirmBtn = Array.from(root.querySelector('[role="dialog"]')!.querySelectorAll('button')).find(
        (b) => b.textContent === 'Delete',
      )!
      await act(async () => {
        confirmBtn.click()
        confirmBtn.click()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(deleteSessionData).toHaveBeenCalledExactlyOnceWith(`conv-${engine}`)
      expect(removeSavedSession).toHaveBeenCalledExactlyOnceWith(`conv-${engine}`)
      expect(savedSessionsSignal.value).toEqual([])
    },
  )
})
