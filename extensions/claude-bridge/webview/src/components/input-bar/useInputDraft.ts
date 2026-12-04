// The textarea is a projection. Async writers address the same owned repository.
import { useLayoutEffect, useCallback } from 'preact/hooks'
import { pendingAttachments } from '../../signals/ui'
import { inputDraftPort } from '../../lib/input-draft-port'
import { bindOwnedDraft, draftOwner, resetOwnedDraft, writeDraft } from '../../lib/draft-owner'
import { appendDraftText, bindRejectedInputDraft } from '../../lib/rejected-input-draft'

interface Args {
  tabId: string | undefined
  textareaRef: { current: HTMLTextAreaElement | null }
  setHasText: (value: boolean) => void
}
export function useInputDraft({ tabId, textareaRef, setHasText }: Args): { clearDraft: () => void; ready: boolean } {
  useLayoutEffect(() => {
    if (!tabId) return
    const el = textareaRef.current
    const owner = draftOwner(tabId)
    let applying = false
    let loaded = false
    if (el) { el.value = ''; el.readOnly = true }
    const unbind = bindOwnedDraft(tabId, value => {
      applying = true; loaded = true
      if (el) { el.value = value.text; el.readOnly = false }
      pendingAttachments.value = value.attachments
      setHasText(!!value.text.trim())
      el?.dispatchEvent(new Event('input', { bubbles: true }))
      applying = false
    })
    const flush = (): void => {
      if (loaded && !applying) writeDraft(draftOwner(owner.tabId),
        { text: el?.value ?? '', attachments: pendingAttachments.peek() })
    }
    const unsubscribe = pendingAttachments.subscribe(flush)
    const reject = el ? bindRejectedInputDraft(tabId, text => {
      el.value = appendDraftText(el.value, text)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }) : () => {}
    el?.addEventListener('input', flush)
    window.addEventListener('pagehide', flush, true)
    return () => {
      // Capture phase/switch cleanup must use the outgoing owner, never activeTabId.
      if (loaded && !applying) writeDraft(draftOwner(owner.tabId), { text: el?.value ?? '', attachments: pendingAttachments.peek() })
      reject(); unbind(); unsubscribe()
      el?.removeEventListener('input', flush)
      window.removeEventListener('pagehide', flush, true)
      if (el) el.readOnly = false
    }
  }, [tabId])
  const clearDraft = useCallback(() => { if (tabId) resetOwnedDraft(tabId) }, [tabId])
  return { clearDraft, ready: !tabId || (inputDraftPort()?.ready(tabId) ?? true) }
}
