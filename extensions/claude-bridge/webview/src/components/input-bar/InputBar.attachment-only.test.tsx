// @vitest-environment jsdom
// An image, a document or a folder goes without any text wherever it can go
// with text: Enter while idle, the queue and the cut-in while a turn runs, on
// every engine. Before, a running turn turned Send into Stop unless text was
// typed, so an attachment alone could not be queued or sent as a clarification.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ sent: vi.fn(), stop: vi.fn() }))

vi.mock('../../hooks/useBridge', () => ({
  useBridge: () => ({
    getConfig: async () => ({}),
    listSkills: async () => [],
    interruptSession: f.stop,
    warmSession: vi.fn(),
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
vi.mock('./ActiveFileStatusBar', () => ({ ActiveFileStatusBar: () => null }))

import { InputBar } from './InputBar'
import { activeTabId, tabs } from '../../signals/tabs'
import { tabPromptReady } from '../../signals/connection'
import { boundTabId } from '../../signals/session-binding'
import { pendingAttachments, tabActivity } from '../../signals/ui'
import type { TabInfo } from '@kamin/bridge-contracts/types'

const IMAGE = { path: '/tmp/bridge-upload-a1/payload/photo.png', name: 'photo.png', ext: 'png' }
const FOLDER = { path: '/home/u/.kamin-bridge/chat-folders/0f8fad5b-d9cb-469f-a165-70867728950e/docs', name: 'docs', ext: '' }

let root: HTMLDivElement
let serial = 0
let id = ''
const field = () => root.querySelector('textarea')!
const key = async (init: KeyboardEventInit) => {
  await act(() => {
    field().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  })
}
const sendButton = () => root.querySelector<HTMLButtonElement>('.send-btn')!

async function mount(engine: string, busy: boolean, attachments: (typeof IMAGE)[]): Promise<void> {
  id = 'attachment-only-' + ++serial
  tabs.value = [{ id, status: 'connected', engine } as TabInfo]
  activeTabId.value = id
  boundTabId.value = id
  tabPromptReady.value = new Map([[id, true]])
  tabActivity.value = new Map(busy ? [[id, { rawTitle: 'working', isWorking: true }]] : [])
  await act(() => render(<InputBar />, root))
  // Attached after the composer has bound its draft, as the paperclip, a drop or a paste does.
  await act(() => { pendingAttachments.value = attachments as never })
}

beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    fn(0)
    return 1
  })
  f.sent.mockClear()
  f.stop.mockClear()
})

afterEach(async () => {
  await act(() => render(null, root))
  pendingAttachments.value = []
  tabActivity.value = new Map()
  root.remove()
  vi.unstubAllGlobals()
})

describe.each(['claude', 'codex', 'antigravity'])('an attachment without text on %s', (engine) => {
  it('is sent with Enter while the chat is idle, as the attachment alone', async () => {
    await mount(engine, false, [IMAGE])
    await key({ key: 'Enter' })
    expect(f.sent).toHaveBeenCalledOnce()
    const [, , message] = f.sent.mock.calls[0]! as [unknown, string, string]
    expect(message.trim()).toBe(IMAGE.path)
  })

  it('is queued with Enter while a turn runs, and Send stays Send', async () => {
    await mount(engine, true, [FOLDER])
    expect(sendButton().getAttribute('data-tooltip')).not.toBe('Stop (interrupt)')
    await key({ key: 'Enter' })
    expect(f.stop).not.toHaveBeenCalled()
    expect(f.sent).toHaveBeenCalledOnce()
    expect((f.sent.mock.calls[0]! as [unknown, string, string])[2].trim()).toBe(FOLDER.path)
  })

  it('without text or attachment, a running turn shows Stop and Enter sends nothing', async () => {
    await mount(engine, true, [])
    expect(sendButton().getAttribute('data-tooltip')).toBe('Stop (interrupt)')
    await key({ key: 'Enter' })
    expect(f.sent).not.toHaveBeenCalled()
    expect(f.stop).not.toHaveBeenCalled()
    sendButton().focus()
    await act(() => sendButton().click())
    expect(f.stop).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(field())
  })
})

describe.each(['codex', 'antigravity'])('cut-in with an attachment alone on %s', (engine) => {
  it('goes with Alt+M while a turn runs', async () => {
    await mount(engine, true, [IMAGE])
    await key({ key: 'm', altKey: true })
    expect(f.sent).toHaveBeenCalledOnce()
    const [, , message, steer] = f.sent.mock.calls[0]! as [unknown, string, string, boolean]
    expect(message.trim()).toBe(IMAGE.path)
    expect(steer).toBe(true)
  })
})
