import { useEffect, useRef, useState } from 'preact/hooks'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import { rememberOriginal } from '../../lib/send-message'
import { pendingAttachments } from '../../signals/ui'
import { showToast } from '../../signals/toasts'
import { HELD_SEND_EXPIRED, HELD_SEND_LIMIT_MS, type SendGate } from './send-gate'

export type HeldSend = {
  tabId: string
  message: string
  draft: WorkspaceDraft
  steer: boolean
  since: number
}

export function sameDraft(a: WorkspaceDraft, b: WorkspaceDraft): boolean {
  return a.text === b.text && a.attachments.length === b.attachments.length && a.attachments.every((file, index) => {
    const other = b.attachments[index]!
    return file.path === other.path && file.name === other.name && file.ext === other.ext && file.dataUri === other.dataUri
  })
}

export function useHeldSend(tabId: string | null, gate: SendGate, stop: boolean,
  field: { current: HTMLTextAreaElement | null }, deliver: (steer: boolean, original: HeldSend) => void) {
  const [held, show] = useState<HeldSend | null>(null)
  // As of now, not as of the render: clearing a draft that is sent is no change of it.
  const live = useRef<HeldSend | null>(null)
  const setHeld = (item: HeldSend | null) => { live.current = item; show(item) }
  const attachments = pendingAttachments.value
  const current = () => ({ text: field.current?.value ?? '', attachments: pendingAttachments.peek() })
  const matches = (item: HeldSend) => sameDraft(item.draft, current())
  function cancel(message?: string) {
    setHeld(null)
    if (message) showToast({ type: 'info', title: 'Message delivery', message })
  }
  function changed() {
    const item = live.current
    if (item && item.tabId === tabId && !matches(item)) cancel('Draft changed. Press Send again to confirm.')
  }
  function hold(id: string, message: string, steer: boolean) {
    const draft = current()
    setHeld({ tabId: id, message, steer, since: Date.now(),
      draft: { text: draft.text, attachments: draft.attachments.map(file => ({ ...file })) } })
  }

  // Never reinterpret Enter using the editor selection at replay completion.
  // A tab switch or a turn that wants Stop leaves the text in the draft.
  useEffect(() => {
    if (!held) return
    if (held.tabId !== tabId || stop) return cancel()
    if (!matches(held)) return changed()
    if (gate === 'wait') {
      const left = HELD_SEND_LIMIT_MS - (Date.now() - held.since)
      const timer = setTimeout(() => cancel(HELD_SEND_EXPIRED), Math.max(0, left))
      return () => clearTimeout(timer)
    }
    cancel()
    rememberOriginal(held.tabId, held.message, held.draft)
    deliver(held.steer, held)
  }, [held, tabId, gate, stop, attachments])
  return { held, hold, cancel, changed, matches }
}
