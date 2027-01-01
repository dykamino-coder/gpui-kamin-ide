// The input bar on a page of its own: a field, its keys and what they send. The
// controls around the field draw nothing. Import this before the bar's own modules.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, vi } from 'vitest'

const f = vi.hoisted(() => ({
  sent: vi.fn(), stop: vi.fn(), warm: vi.fn(), reconnect: vi.fn(), mode: vi.fn(), selection: vi.fn(),
}))
/** What the bar asks of the host; a test adds or replaces calls of its own. */
const bridge = vi.hoisted((): Record<string, unknown> => ({}))
export { bridge, f }

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))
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
import { tabActivity } from '../../signals/ui'
import { InputBar } from './InputBar'

Object.assign(bridge, {
  getConfig: async () => ({}), listSkills: async () => [], getEditorSelection: f.selection,
  interruptSession: f.stop, warmSession: f.warm, reconnectTab: f.reconnect, changePermissionMode: f.mode,
})

export let root: HTMLDivElement
let serial = 0

/** A connected, ready chat on the screen, under an id no other test has; `also` adds chats beside it. */
export function openTab(name: string, over: Partial<TabInfo> = {}, also: string[] = []): string {
  const id = `${name}-${++serial}`
  const ids = [id, ...also.map((suffix) => id + suffix)]
  tabs.value = ids.map((id) => ({ id, status: 'connected', engine: 'claude', ...over }) as TabInfo)
  tabPromptReady.value = new Map(ids.map((id) => [id, true]))
  tabActivity.value = new Map()
  activeTabId.value = id
  boundTabId.value = id
  return id
}

export const tick = async () => {
  await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve() })
}
export async function mount(): Promise<void> {
  await act(() => render(<InputBar />, root))
  await tick()
}
export const field = () => root.querySelector('textarea')!
export const button = () => root.querySelector<HTMLButtonElement>('.send-btn')!
export async function type(text: string): Promise<void> {
  await act(() => {
    field().value = text
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
export function pressNow(key: string, init: KeyboardEventInit = {}): void {
  field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
}
export const enterNow = () => pressNow('Enter')
export const enter = async () => { await act(enterNow) }

beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    fn(0)
    return 1
  })
  for (const call of Object.values(f)) call.mockClear()
  f.selection.mockReset().mockResolvedValue(null)
})
afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  vi.unstubAllGlobals()
})
