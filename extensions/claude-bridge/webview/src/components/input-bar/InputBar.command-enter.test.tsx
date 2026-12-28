// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({
  sent: vi.fn(),
  skills: [
    { name: 'plan-day', description: 'Plan', argumentHint: '<date>' },
    { name: 'plan-day-long', description: 'Plan more' },
  ],
}))
vi.mock('../../hooks/useBridge', () => {
  const bridge = { getConfig: async () => ({}), listSkills: async () => f.skills, getEditorSelection: async () => null }
  return { useBridge: () => bridge }
})
vi.mock('../../lib/send-message', () => ({ sendMessageToTab: (...args: unknown[]) => f.sent(...args), rememberOriginal: vi.fn() }))
vi.mock('../../hooks/useClipboardPaste', () => ({ useClipboardPaste: () => ({ onPaste() {} }) }))
vi.mock('../../hooks/useVoiceInput', () => ({ useVoiceInput: () => [{}, { setVisible() {} }] }))
vi.mock('./InputControls', () => ({ InputControls: () => null }))
vi.mock('./AttachButton', () => ({ AttachButton: () => null }))
vi.mock('./VoiceButton', () => ({ VoiceButton: () => null }))
vi.mock('./UsageLimitsRow', () => ({ UsageLimitsRow: () => null }))
vi.mock('./ScrollDownPill', () => ({ ScrollDownPill: () => null }))
vi.mock('./ActiveFileStatusBar', () => ({ ActiveFileStatusBar: () => null }))

import type { TabInfo } from '@kamin/bridge-contracts/types'
import { tabPromptReady } from '../../signals/connection'
import { boundTabId } from '../../signals/session-binding'
import { activeTabId, tabs } from '../../signals/tabs'
import { InputBar } from './InputBar'

let root: HTMLDivElement
let serial = 0
const field = () => root.querySelector('textarea')!
const rows = () => [...root.querySelectorAll('.slash-autocomplete.visible .slash-item')]
const settle = async () => {
  await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve() })
}
async function type(value: string) {
  await act(() => { field().value = value; field().dispatchEvent(new Event('input', { bubbles: true })) })
  await settle()
}
async function press(key: string) {
  await act(() => { field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  await settle()
}
const sent = () => f.sent.mock.calls.map((call) => call[2])

beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { fn(0); return 1 })
  f.sent.mockClear()
})
afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  vi.unstubAllGlobals()
})

it.each(['claude', 'codex', 'antigravity'] as const)('%s: one Enter sends a command typed in full, a part of it is completed first', async (engine) => {
  const id = `command-${++serial}`
  tabs.value = [{ id, status: 'connected', engine } as TabInfo]
  activeTabId.value = id
  boundTabId.value = id
  tabPromptReady.value = new Map([[id, true]])
  await act(() => render(<InputBar />, root))
  await settle()

  // It takes arguments, and Claude's console runs it without them as well.
  await type('/plan-day')
  expect(rows()).toHaveLength(2)
  await press('Enter')
  expect(sent()).toEqual(['/plan-day'])
  expect(field().value).toBe('')
  expect(rows()).toHaveLength(0)

  await type('/plan-da')
  await press('Enter')
  expect(sent()).toHaveLength(1)
  expect(field().value).toBe('/plan-day')
  await press('Enter')
  expect(sent()).toEqual(['/plan-day', '/plan-day'])

  await type('/plan-day')
  await press('ArrowDown')
  await press('Enter')
  expect(sent()).toHaveLength(2)
  expect(field().value).toBe('/plan-day-long')

  // The list opens under a resting pointer: that is not a choice.
  await type('/plan-day')
  await act(() => { rows()[1].dispatchEvent(new MouseEvent('mouseenter')) })
  await press('Enter')
  expect(sent()).toEqual(['/plan-day', '/plan-day', '/plan-day'])
})