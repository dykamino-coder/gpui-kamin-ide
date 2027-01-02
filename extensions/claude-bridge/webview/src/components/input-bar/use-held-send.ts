import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { AgentEngine } from '@kamin/bridge-contracts/types'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import { rememberOriginal } from '../../lib/send-message'
import { pendingAttachments } from '../../signals/ui'
import { showToast } from '../../signals/toasts'
import { attachActiveFile, selectionFor } from '../../signals/file-viewer'
import { chatEngine, engineSwitchByTab } from '../../signals/engine-switch'
import { HELD_SEND_EXPIRED, HELD_SEND_LIMIT_MS, type SendGate } from './send-gate'

export type HeldSend = {
  tabId: string
  message: string
  draft: WorkspaceDraft
  steer: boolean
  since: number
  /** The engine it was written for. */
  engine?: AgentEngine
  /** It names the open file. */
  withFile?: boolean
}

export function sameDraft(a: WorkspaceDraft, b: WorkspaceDraft): boolean {
  return a.text === b.text && a.attachments.length === b.attachments.length && a.attachments.every((file, index) => {
    const other = b.attachments[index]!
    return file.path === other.path && file.name === other.name && file.ext === other.ext && file.dataUri === other.dataUri
  })
}

// Enter is a decision the draft alone cannot restore. Track the mounted
// composers that have one waiting, without making a second copy of the text.
const waiting = new Set<object>()
export const hasHeldSend = (): boolean => waiting.size > 0

export function useHeldSend(tabId: string | null, gate: SendGate, stop: boolean,
  field: { current: HTMLTextAreaElement | null }, deliver: (steer: boolean, original: HeldSend) => void) {
  const [held, show] = useState<HeldSend | null>(null)
  // As of now, not as of the render: clearing a draft that is sent is no change of it.
  const live = useRef<HeldSend | null>(null)
  useLayoutEffect(() => () => { waiting.delete(live) }, [])
  const setHeld = (item: HeldSend | null) => {
    if (item) waiting.add(live)
    else waiting.delete(live)
    live.current = item
    show(item)
  }
  const attachments = pendingAttachments.value
  const attaches = attachActiveFile.value
  const engine = tabId ? chatEngine(tabId) : undefined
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
    setHeld({ tabId: id, message, steer, since: Date.now(), engine: chatEngine(id), withFile: attachActiveFile.peek() && !!selectionFor(id),
      draft: { text: draft.text, attachments: draft.attachments.map(file => ({ ...file })) } })
  }

  // Never reinterpret Enter using the editor selection at replay completion.
  // A tab switch or a turn that wants Stop leaves the text in the draft.
  useEffect(() => {
    if (!held) return
    if (held.tabId !== tabId || stop) return cancel()
    if (!matches(held)) return changed()
    // The selection stays the one of the moment of Enter, but not against the person's word.
    if (held.withFile && !attaches) return cancel('The open file is no longer attached. Press Send again to confirm.')
    // As of now: the pick can be refused between the render that lets the message go and this.
    const goes = chatEngine(held.tabId)
    if (held.engine && held.engine !== goes) {
      // The person's next pick takes it along; a refused one, or a move made elsewhere, does not.
      if (engineSwitchByTab.peek().get(held.tabId)?.pickedHere) return setHeld({ ...held, engine: goes })
      return cancel('Message not sent: the chat is not on the engine it was written for. Your text stays in the input.')
    }
    if (gate === 'wait') {
      const left = HELD_SEND_LIMIT_MS - (Date.now() - held.since)
      const timer = setTimeout(() => cancel(HELD_SEND_EXPIRED), Math.max(0, left))
      return () => clearTimeout(timer)
    }
    cancel()
    rememberOriginal(held.tabId, held.message, held.draft)
    deliver(held.steer, held)
  }, [held, tabId, gate, stop, attachments, engine, attaches])
  return { held, hold, cancel, changed, matches }
}
