// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ sent: vi.fn(), mode: vi.fn(), stop: vi.fn() }))

vi.mock('../../hooks/useBridge', () => ({
  useBridge: () => ({
    getConfig: async () => ({}),
    listSkills: async () => [],
    interruptSession: f.stop,
    changePermissionMode: f.mode,
    getEditorSelection: vi.fn().mockResolvedValue(null),
  }),
}))
vi.mock('../../lib/send-message', () => ({
  sendMessageToTab: (...args: unknown[]) => f.sent(...args),
  rememberOriginal: vi.fn(),
}))
vi.mock('../../hooks/useInputHistory', () => ({ useInputHistory: () => ({ push() {}, reset() {} }) }))
vi.mock('../../hooks/useClipboardPaste', () => ({ useClipboardPaste: () => ({ onPaste() {} }) }))
vi.mock('../../hooks/useVoiceInput', () => ({ useVoiceInput: () => [{}, { setVisible() {} }] }))
vi.mock('./InputControls', () => ({ InputControls: () => null }))
vi.mock('./AttachButton', () => ({ AttachButton: () => null }))
vi.mock('./VoiceButton', () => ({ VoiceButton: () => null }))
vi.mock('./UsageLimitsRow', () => ({ UsageLimitsRow: () => null }))
vi.mock('./ScrollDownPill', () => ({ ScrollDownPill: () => null }))
vi.mock('./ActiveFileStatusBar', () => ({ ActiveFileStatusBar: () => null }))

import { InputBar } from './InputBar'
import { activeTabId, tabs } from '../../signals/tabs'
import { tabPromptReady } from '../../signals/connection'
import { boundTabId } from '../../signals/session-binding'
import { activeWidgets, showQuestion } from '../../signals/widgets'
import { DEFAULT_WORKSPACE_PERMISSION } from '@kamin/bridge-contracts/permission-policy'
import { tabActivity } from '../../signals/ui'
import type { TabInfo } from '@kamin/bridge-contracts/types'

let root: HTMLDivElement
let serial = 0

const tick = async () => {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
}

const field = () => root.querySelector('textarea')!
const button = () => root.querySelector<HTMLButtonElement>('.send-btn')!
const enterNow = () =>
  field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    fn(0)
    return 1
  })
  f.sent.mockClear()
  f.stop.mockClear()
  f.mode.mockClear()
  const id = 'send-parity-' + ++serial
  tabs.value = [{ id, status: 'connected', engine: 'claude' } as TabInfo]
  activeTabId.value = id
  boundTabId.value = id
  tabPromptReady.value = new Map([[id, true]])
  tabActivity.value = new Map()
})

afterEach(async () => {
  await act(() => render(null, root))
  activeWidgets.value = []
  root.remove()
  vi.unstubAllGlobals()
})

it.each(['claude', 'codex', 'antigravity'] as const)('%s: Shift+Tab enters Plan without sending the draft', async engine => {
  const id = activeTabId.peek()!
  tabs.value = [{ id, sessionId: 's', status: 'connected', engine } as TabInfo]
  await act(() => render(<InputBar />, root))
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
  await act(() => render(<InputBar />, root))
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

      await act(() => render(<InputBar />, root))
      await tick()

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
