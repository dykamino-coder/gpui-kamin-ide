// The textarea is a projection. Async writers address the same owned repository.
import { useLayoutEffect, useCallback } from 'preact/hooks'
import { pendingAttachments } from '../../signals/ui'
import { draftTab, inputDraftPort } from '../../lib/input-draft-port'
import { composing, earlyText, noteEarly } from '../../lib/early-draft'
import { bindOwnedDraft, draftOwner, flushOwnedDraft, resetOwnedDraft, retainOwnedDrafts, writeDraft } from '../../lib/draft-owner'
import { tabs } from '../../signals/tabs'

interface Args {
  tabId: string | undefined
  textareaRef: { current: HTMLTextAreaElement | null }
  setHasText: (value: boolean) => void
}
export function useInputDraft({ tabId, textareaRef, setHasText }: Args): { clearDraft: () => void; ready: boolean } {
  useLayoutEffect(() => tabs.subscribe(list => retainOwnedDrafts(list.map(tab => tab.id))), [])
  useLayoutEffect(() => {
    if (!tabId) return
    const el = textareaRef.current
    const owner = draftOwner(tabId)
    let applying = false
    let loaded = false
    // The stored draft may take a moment. The input is the person's meanwhile.
    const previous = el?.value
    if (el) {
      draftTab.set(el, tabId)
      el.value = earlyText(tabId)
    }
    // The field still has the height of the chat that stood here before.
    let unfit = el?.value !== previous
    const restored = (): void => {
      unfit = false
      el?.dispatchEvent(Object.assign(new Event('input', { bubbles: true }), { draftRestore: true }))
    }
    pendingAttachments.value = []
    setHasText(!!el?.value.trim())
    const unbind = bindOwnedDraft(tabId, value => {
      applying = true; loaded = true
      const textChanged = el && el.value !== value.text
      if (el && textChanged) {
        // What was typed meanwhile goes on where the person types it.
        const typed = el.value, left = typed && value.text.endsWith(typed) ? typed.length - el.selectionEnd : 0
        el.value = value.text
        if (left) el.setSelectionRange(value.text.length - left, value.text.length - left)
      }
      pendingAttachments.value = value.attachments
      setHasText(!!value.text.trim())
      if (textChanged || unfit) restored()
      applying = false
    })
    if (unfit) restored()
    const flush = (): void => {
      if (loaded && !applying) writeDraft(draftOwner(owner.tabId),
        { text: el?.value ?? '', attachments: pendingAttachments.peek() })
    }
    const unsubscribe = pendingAttachments.subscribe(flush)
    const typed = (): void => { if (loaded) flush(); else noteEarly(tabId, el?.value ?? '') }
    el?.addEventListener('input', typed)
    // Only a draft that is still to come waits for the word.
    const word = (event: Event): void => {
      if (loaded) return
      typed()
      composing(tabId, event.type === 'compositionstart')
    }
    el?.addEventListener('compositionstart', word)
    el?.addEventListener('compositionend', word)
    const persist = (): void => { flush(); flushOwnedDraft(owner) }
    window.addEventListener('pagehide', persist, true)
    return () => {
      composing(tabId, false)
      // Capture phase/switch cleanup must use the previous owner, never activeTabId.
      if (loaded && !applying) writeDraft(draftOwner(owner.tabId), { text: el?.value ?? '', attachments: pendingAttachments.peek() })
      flushOwnedDraft(owner)
      unbind(); unsubscribe()
      el?.removeEventListener('input', typed)
      if (el) draftTab.set(el, null)
      el?.removeEventListener('compositionstart', word)
      el?.removeEventListener('compositionend', word)
      window.removeEventListener('pagehide', persist, true)
    }
  }, [tabId])
  const clearDraft = useCallback(() => { if (tabId) resetOwnedDraft(tabId) }, [tabId])
  return { clearDraft, ready: !tabId || (inputDraftPort()?.ready(tabId) ?? true) }
}
