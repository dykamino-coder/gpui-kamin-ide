// @vitest-environment jsdom
// Enter while a restored chat still loads its transcript: the message is held,
// the composer says so, and it is sent by itself once the chat has loaded.
// Before, Enter did nothing at all in that window and the input looked ready.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ sent: vi.fn(), stop: vi.fn(), reconnect: vi.fn(), warm: vi.fn() }))

vi.mock('../../hooks/useBridge', () => ({
  useBridge: () => ({
    getConfig: async () => ({}),
    listSkills: async () => [],
    interruptSession: f.stop,
    warmSession: f.warm,
    reconnectTab: f.reconnect,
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
import { HELD_SEND_LIMIT_MS, HELD_SEND_NOTICE } from './send-gate'
import { activeTabId, tabs } from '../../signals/tabs'
import { attachActiveFile, hostEditorSelection } from '../../signals/file-viewer'
import { tabPromptReady } from '../../signals/connection'
import { boundTabId } from '../../signals/session-binding'
import { hasHeldSend } from './use-held-send'
import { tabActivity } from '../../signals/ui'
import { toasts } from '../../signals/toasts'
import { beginEngineSwitch, endEngineSwitch } from '../../signals/engine-switch'
import { REPLAY_STALL_MS, setReplayProgress } from '../../signals/replay-progress'
import type { TabInfo } from '@kamin/bridge-contracts/types'

let root: HTMLDivElement
let serial = 0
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

beforeEach(async () => {
  root = document.createElement('div')
  document.body.append(root)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    fn(0)
    return 1
  })
  f.sent.mockClear()
  f.warm.mockClear()
  f.reconnect.mockClear()
  toasts.value = []
  id = 'held-send-' + ++serial
  tabs.value = [{ id, status: 'connected', engine: 'claude', dormant: true } as TabInfo]
  activeTabId.value = id
  boundTabId.value = id
  tabPromptReady.value = new Map([[id, true]])
  tabActivity.value = new Map()
  await act(() => render(<InputBar />, root))
  await tick()
})

afterEach(async () => {
  endEngineSwitch(id)
  setReplayProgress(id, null)
  await act(() => render(null, root))
  root.remove()
  vi.unstubAllGlobals()
})

describe('Enter while the chat still loads', () => {
  it('sends the editor context captured on Enter even if the editor moves on', async () => {
    const before = attachActiveFile.peek()
    try {
      await type('review this')
      attachActiveFile.value = true
      hostEditorSelection.value = { tabId: id, selection: { path: '/first', startLine: 1, endLine: 2, text: 'original selection' } }
      await act(() => setReplayProgress(id, 10))
      await enter()
      expect(hasHeldSend()).toBe(true)
      hostEditorSelection.value = { tabId: id, selection: { path: '/later', startLine: 3, endLine: 4, text: 'later selection' } }
      await act(() => setReplayProgress(id, null))
      await tick()
      expect(f.sent).toHaveBeenCalledOnce()
      expect(hasHeldSend()).toBe(false)
      expect(f.sent.mock.calls[0]![2]).toContain('original selection')
      expect(f.sent.mock.calls[0]![2]).not.toContain('/later')
      expect(field().value).toBe('')
    } finally {
      hostEditorSelection.value = null
      attachActiveFile.value = before
    }
  })

  it.each([false, true])('does not authorize replacement text (synchronized: %s)', async (restored) => {
    await type('confirmed')
    await act(() => setReplayProgress(id, 10))
    await enter()
    await act(() => {
      field().value = 'unconfirmed'
      field().dispatchEvent(Object.assign(new Event('input', { bubbles: true }), { draftRestore: restored }))
    })
    await act(() => setReplayProgress(id, null))
    await tick()
    expect(f.sent).not.toHaveBeenCalled()
    expect(field().value).toBe('unconfirmed')
    expect(notice()).toBeNull()
    await enter()
    expect(f.sent).toHaveBeenCalledOnce()
  })

  it('leaves candidate confirmation to the input method', async () => {
    await type('unfinished')
    const event = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })
    await act(() => { field().dispatchEvent(event) })
    expect(f.sent).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
    expect(field().value).toBe('unfinished')
    field().dispatchEvent(new CompositionEvent('compositionend'))
    await enter()
    expect(f.sent).toHaveBeenCalledOnce()
  })

  it('holds the message, says so, and sends it once the chat has loaded', async () => {
    await type('hello after restart')
    expect(f.warm).toHaveBeenCalledOnce()
    // The wake starts the transcript download.
    await act(() => setReplayProgress(id, 10))
    await enter()
    expect(f.sent).not.toHaveBeenCalled()
    expect(notice()?.textContent).toContain(HELD_SEND_NOTICE)
    expect(field().value).toBe('hello after restart')

    await act(() => setReplayProgress(id, null))
    await tick()
    expect(f.sent).toHaveBeenCalledOnce()
    expect(JSON.stringify(f.sent.mock.calls[0])).toContain('hello after restart')
    expect(notice()).toBeNull()
    // Emptying the input it was sent from is no change of the held message.
    expect(field().value).toBe('')
    expect(toasts.peek()).toEqual([])
  })

  it.each(['moved', 'refused'])('a message held while the chat goes to a picked engine: %s', async (outcome) => {
    beginEngineSwitch(id, 'codex', 'gpt-6.3-astra', 'ChatGPT')
    await type('for the picked engine')
    await act(() => setReplayProgress(id, 10))
    await enter()
    await act(() => {
      endEngineSwitch(id)
      if (outcome === 'moved') tabs.value = tabs.value.map((tab) => ({ ...tab, engine: 'codex' }))
      setReplayProgress(id, null)
    })
    await tick()
    expect(f.sent).toHaveBeenCalledTimes(outcome === 'moved' ? 1 : 0)
    expect(field().value).toBe(outcome === 'moved' ? '' : 'for the picked engine')
    expect(notice()).toBeNull()
    expect(toasts.peek()).toHaveLength(outcome === 'moved' ? 0 : 1)
  })

  it('a pick made after Enter takes the held message along', async () => {
    await type('written before the pick')
    await act(() => setReplayProgress(id, 10))
    await enter()
    await act(() => { beginEngineSwitch(id, 'codex', 'gpt-6.3-astra', 'ChatGPT') })
    await tick()
    expect(notice()).not.toBeNull()
    await act(() => {
      endEngineSwitch(id)
      tabs.value = tabs.value.map((tab) => ({ ...tab, engine: 'codex' }))
      setReplayProgress(id, null)
    })
    await tick()
    expect(f.sent).toHaveBeenCalledOnce()
    expect(toasts.peek()).toEqual([])
  })

  it('keeps a manual disconnect through draft edits, then reconnects and sends exactly once', async () => {
    tabs.value = [{ id, status: 'disconnected', engine: 'claude', manuallyDisconnected: true } as TabInfo]
    await tick()
    expect(field().placeholder).toContain('Send')
    field().focus()
    await type('wait for me')
    expect(f.warm).not.toHaveBeenCalled()
    expect(f.reconnect).not.toHaveBeenCalled()
    await enter()
    expect(f.reconnect).toHaveBeenCalledExactlyOnceWith(id)
    expect(f.sent).not.toHaveBeenCalled()
    await act(() => { tabs.value = [{ id, status: 'connecting', engine: 'claude' } as TabInfo] })
    await tick()
    expect(f.sent).toHaveBeenCalledOnce()
    expect(JSON.stringify(f.sent.mock.calls[0])).toContain('wait for me')
  })

  // Live after a restart: Enter came before the wake had connected the
  // restored chat; it read as disconnected and the message was refused.
  it('holds Enter on a restored chat that is not connected yet and sends it once it connects', async () => {
    tabs.value = [{ id, status: 'disconnected', engine: 'claude', dormant: true } as TabInfo]
    await tick()
    await type('typed right after the restart')
    await enter()
    expect(f.sent).not.toHaveBeenCalled()
    expect(notice()?.textContent).toContain(HELD_SEND_NOTICE)
    expect(f.warm).toHaveBeenCalledOnce()

    await act(() => {
      tabs.value = [{ id, status: 'connecting', engine: 'claude' } as TabInfo]
    })
    await tick()
    expect(f.sent).toHaveBeenCalledOnce()
    expect(JSON.stringify(f.sent.mock.calls[0])).toContain('typed right after the restart')
  })

  it('gives the text back with the reason when the chat never connects', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      tabs.value = [{ id, status: 'disconnected', engine: 'claude', dormant: true } as TabInfo]
      await tick()
      await type('never connects')
      await enter()
      expect(notice()).not.toBeNull()
      await act(() => {
        vi.advanceTimersByTime(HELD_SEND_LIMIT_MS + 1)
      })
      await tick()
      expect(notice()).toBeNull()
      expect(f.sent).not.toHaveBeenCalled()
      expect(field().value).toBe('never connects')
    } finally {
      vi.useRealTimers()
    }
  })

  // NOT-LOADED: the replay sent progress and never its completion; the chat
  // was connected and drawn, yet the message waited for good.
  it('sends a held message once a replay that never completes is given up', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      await type('sent after the stall')
      await act(() => setReplayProgress(id, 40))
      await enter()
      expect(notice()?.textContent).toContain(HELD_SEND_NOTICE)
      await act(() => {
        vi.advanceTimersByTime(REPLAY_STALL_MS + 1)
      })
      await tick()
      expect(f.sent).toHaveBeenCalledOnce()
      expect(JSON.stringify(f.sent.mock.calls[0])).toContain('sent after the stall')
    } finally {
      vi.useRealTimers()
    }
  })

  it('Cancel keeps the text in the composer and sends nothing', async () => {
    await type('keep me')
    await act(() => setReplayProgress(id, 10))
    await enter()
    await act(() => (notice()!.querySelector('button') as HTMLButtonElement).click())
    await act(() => setReplayProgress(id, null))
    await tick()
    expect(f.sent).not.toHaveBeenCalled()
    expect(field().value).toBe('keep me')
  })
})
