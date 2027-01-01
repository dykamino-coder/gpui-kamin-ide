// @vitest-environment jsdom
// An image, a document or a folder goes without any text wherever it can go
// with text: Enter while idle, the queue and the cut-in while a turn runs, on
// every engine. Before, a running turn turned Send into Stop unless text was
// typed, so an attachment alone could not be queued or sent as a clarification.
import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import { button, f, field, mount as show, openTab, pressNow } from './input-bar.test-support'
import { pendingAttachments, tabActivity } from '../../signals/ui'
import type { TabInfo } from '@kamin/bridge-contracts/types'

const IMAGE = { path: '/tmp/bridge-upload-a1/payload/photo.png', name: 'photo.png', ext: 'png' }
const FOLDER = { path: '/home/u/.kamin-bridge/chat-folders/0f8fad5b-d9cb-469f-a165-70867728950e/docs', name: 'docs', ext: '' }

const key = async (init: KeyboardEventInit) => { await act(() => pressNow(init.key!, init)) }

async function mount(engine: string, busy: boolean, attachments: (typeof IMAGE)[]): Promise<void> {
  const id = openTab('attachment-only', { engine: engine as TabInfo['engine'] })
  if (busy) tabActivity.value = new Map([[id, { rawTitle: 'working', isWorking: true }]])
  await show()
  // Attached after the composer has bound its draft, as the paperclip, a drop or a paste does.
  await act(() => { pendingAttachments.value = attachments as never })
}

afterEach(() => {
  pendingAttachments.value = []
  tabActivity.value = new Map()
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
    expect(button().getAttribute('data-tooltip')).not.toBe('Stop (interrupt)')
    await key({ key: 'Enter' })
    expect(f.stop).not.toHaveBeenCalled()
    expect(f.sent).toHaveBeenCalledOnce()
    expect((f.sent.mock.calls[0]! as [unknown, string, string])[2].trim()).toBe(FOLDER.path)
  })

  it('without text or attachment, a running turn shows Stop and Enter sends nothing', async () => {
    await mount(engine, true, [])
    expect(button().getAttribute('data-tooltip')).toBe('Stop (interrupt)')
    await key({ key: 'Enter' })
    expect(f.sent).not.toHaveBeenCalled()
    expect(f.stop).not.toHaveBeenCalled()
    button().focus()
    await act(() => button().click())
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
