// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({
  listeners: new Map<string, (...args: unknown[]) => void>(),
  invoke: vi.fn(),
  sent: vi.fn(),
  stop: vi.fn(),
  warm: vi.fn(),
}))

vi.mock('../../hooks/useBridge', () => ({
  useBridge: () => ({
    getConfig: async () => ({}),
    listSkills: async () => [],
    interruptSession: f.stop,
    warmSession: f.warm,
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

vi.mock('../../lib/bridge-transport', () => ({
  invShown: f.invoke,
  sub: (key: string, fn: (...args: unknown[]) => void) => f.listeners.set(key, fn),
}))
vi.mock('../../browser/shell/session-actions', () => ({ activateSession: vi.fn() }))
import { connectDrafts, DraftNotice } from '../../browser/drafts'
import { retainOwnedDrafts } from '../../lib/draft-owner'
import { inputDraftPort } from '../../lib/input-draft-port'
import { InputBar } from './InputBar'
import { activeTabId, tabs } from '../../signals/tabs'
import { tabPromptReady } from '../../signals/connection'
import { boundTabId } from '../../signals/session-binding'
import { tabActivity } from '../../signals/ui'
import type { TabInfo } from '@kamin/bridge-contracts/types'

let root: HTMLDivElement
let id = ''

const tick = async () => {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
}
const field = () => root.querySelector('textarea')!
const notice = () => root.querySelector('.held-send')
const type = async (text: string) => {
  await act(() => {
    field().value = text
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const enter = async () => {
  await act(() => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

const value = (text: string) => ({ text, attachments: [] })
const unmount = () => {
  act(() => render(null, root))
  retainOwnedDrafts([])
}
afterEach(() => {
  unmount()
  root.remove()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})
async function open() {
  connectDrafts()
  await act(() =>
    render(
      <>
        <DraftNotice problemsOnly />
        <InputBar />
      </>,
      root,
    ),
  )
  await tick()
}
it.each(['returned', 'conflict'].flatMap((mode) => [true, false].map((reload) => ({ mode, reload }))))(
  'Enter sends only local typing during $mode (reload: $reload)',
  async ({ mode, reload }) => {
    root = document.createElement('div')
    document.body.append(root)
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
      fn(0)
      return 1
    })
    id = 'choice-' + mode + reload
    tabs.value = [{ id, status: 'connected', engine: 'claude' } as TabInfo]
    activeTabId.value = boundTabId.value = id
    tabPromptReady.value = new Map([[id, true]])
    tabActivity.value = new Map()
    f.sent.mockClear()
    let state = { revision: 1, value: value('') }
    const updated = vi.fn()
    f.invoke.mockImplementation(async (channel, _tab, base, patch) => {
      if (channel !== 'workspace:draft:update') return state
      const accepted = base === state.revision
      if (accepted) {
        updated(patch)
        state = { revision: base + 1, value: value(patch.text) }
      }
      return { accepted, state }
    })
    await open()
    state = { revision: 2, value: value('A') }
    act(() => {
      field().value = 'B'
      field().dispatchEvent(new Event('input', { bubbles: true }))
      f.listeners.get('workspace:draft:state')!(id, {
        ...state,
        returned: mode === 'returned' ? state.value : undefined,
      })
    })
    await tick()
    const choice = mode === 'returned' ? 'Put it back in front' : 'Use workspace draft'
    expect(root.textContent).toContain(choice)
    await type('B edited')
    expect(inputDraftPort()!.ready(id)).toBe(true)
    if (reload) {
      unmount()
      await open()
    }
    expect(field().value).toBe('B edited')
    expect(root.textContent).toContain(choice)
    act(() => f.listeners.get('bridge:reconnected')!())
    await tick()
    await enter()
    await tick()
    expect(notice()).toBeNull()
    expect(f.sent).toHaveBeenCalledOnce()
    expect(f.sent.mock.calls[0]![2]).toBe('B edited')
    expect(field().value).toBe('')
    expect(root.textContent).toContain(choice)
    expect(updated).not.toHaveBeenCalled()
    act(() => f.listeners.get('bridge:reconnected')!())
    await tick()
    expect(field().value).toBe('')
    expect(root.textContent).toContain(choice)
    unmount()
    await open()
    expect(field().value).toBe('')
    expect(root.textContent).toContain(choice)
    act(() => [...root.querySelectorAll('button')].find((button) => button.textContent === choice)!.click())
    await tick()
    expect(field().value).toBe('A')
    expect(f.sent).toHaveBeenCalledOnce()
  },
)
