// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionSidebar } from './SessionSidebar'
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

describe('SessionSidebar saved conversation deletion', () => {
  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: confirms and deletes saved conversation via session:delete-data',
    async (engine) => {
      const saved: SavedSession = {
        conversationId: `conv-${engine}`,
        cwd: '/project',
        folderName: 'project',
        label: `Saved ${engine} chat`,
        model: 'default',
        messageCount: 1,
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
      await act(() => {
        dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }))
      })
      expect(root.querySelector('[role="dialog"]')).toBeNull()
      expect(document.activeElement).toBe(deleteBtn)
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
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(deleteSessionData).toHaveBeenCalledExactlyOnceWith(`conv-${engine}`)
      expect(removeSavedSession).toHaveBeenCalledExactlyOnceWith(`conv-${engine}`)
      expect(savedSessionsSignal.value).toEqual([])
    },
  )
})
