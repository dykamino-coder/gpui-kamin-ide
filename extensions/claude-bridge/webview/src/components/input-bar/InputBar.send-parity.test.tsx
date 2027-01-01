// @vitest-environment jsdom
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { button, enterNow, f, field, mount, openTab } from './input-bar.test-support'
import { activeTabId, tabs } from '../../signals/tabs'
import { tabPromptReady } from '../../signals/connection'
import { activeWidgets, showQuestion } from '../../signals/widgets'
import { DEFAULT_WORKSPACE_PERMISSION } from '@kamin/bridge-contracts/permission-policy'
import { tabActivity } from '../../signals/ui'
import type { TabInfo } from '@kamin/bridge-contracts/types'

beforeEach(() => { openTab('send-parity') })
afterEach(() => { activeWidgets.value = [] })

it.each(['claude', 'codex', 'antigravity'] as const)('%s: Shift+Tab enters Plan without sending the draft', async engine => {
  const id = activeTabId.peek()!
  tabs.value = [{ id, sessionId: 's', status: 'connected', engine } as TabInfo]
  await mount()
  field().value = 'pending draft'
  const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
  await act(() => { field().dispatchEvent(event) })
  expect(f.mode).toHaveBeenCalledExactlyOnceWith(id, 'readOnly', 's')
  expect(event.defaultPrevented).toBe(true)
  expect(field().value).toBe('pending draft')
  expect(f.sent).not.toHaveBeenCalled()

  const press = () => field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
  await act(() => {
    tabs.value = [{ ...tabs.peek()[0]!, workspacePermission: 'readOnly', permissionSelection: {
      origin: 'manual', workspace: 'readOnly', engine: 'readOnly', beforePlan: { workspace: 'acceptEdits', engine: 'acceptEdits' },
    } }]
  })
  await act(() => { press() })
  expect(f.mode).toHaveBeenNthCalledWith(2, id, 'acceptEdits', 's')
  await act(() => {
    tabs.value = [{ id, sessionId: 's', status: 'connected', engine, workspacePermission: 'readOnly' } as TabInfo]
  })
  await act(() => { press() })
  expect(f.mode).toHaveBeenNthCalledWith(3, id, DEFAULT_WORKSPACE_PERMISSION, 's')
})

it.each(['claude', 'codex', 'antigravity'] as const)('%s: Shift+Tab leaves a busy turn and a waiting plan alone', async engine => {
  const id = activeTabId.peek()!
  tabs.value = [{ id, sessionId: 's', engine, status: 'connected', workspacePermission: 'readOnly' } as TabInfo]
  tabActivity.value = new Map([[id, { rawTitle: 'Thinking', isWorking: true }]])
  await mount()
  const press = () => field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }))
  await act(() => { press() })
  expect(f.mode).not.toHaveBeenCalled()
  await act(() => { tabActivity.value = new Map() })
  showQuestion(id, 'elicitation', 'p', { tabId: id, request: { requestId: 'p', toolName: 'ExitPlanMode', message: 'Plan' } })
  await act(() => { press() })
  expect(f.mode).not.toHaveBeenCalled()
  expect(activeWidgets.peek()).toMatchObject([{ requestId: 'p', resolved: false }])
})

describe('InputBar busy placeholder and empty Enter parity', () => {
  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: working activity keeps queue placeholder and empty Enter never stops the turn',
    async (engine) => {
      const id = activeTabId.peek()!
      tabs.value = [{ id, status: 'connected', engine } as TabInfo]
      // Simulate CLI flipping promptReady=true while activity spinner is still working.
      tabPromptReady.value = new Map([[id, true]])
      tabActivity.value = new Map([[id, { rawTitle: 'Thinking', isWorking: true }]])

      await mount()

      expect(field().placeholder).toBe('Type to queue message... (will send when ready)')
      expect(field().placeholder).not.toContain('Enter to send')
      expect(button().getAttribute('aria-label')).toBe('Stop')

      // Empty Enter must be a no-op, never interrupting the active turn.
      await act(() => {
        enterNow()
      })
      expect(f.stop).not.toHaveBeenCalled()
      expect(f.sent).not.toHaveBeenCalled()

      // Explicit click on Stop button still interrupts the turn.
      await act(() => {
        button().click()
      })
      expect(f.stop).toHaveBeenCalledExactlyOnceWith(id)
    },
  )
})
