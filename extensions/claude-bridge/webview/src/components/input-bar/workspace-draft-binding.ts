// Ties the shared textarea to the host's port without sending a restored draft back.
import type { InputDraftPort } from '../../lib/input-draft-port'
import { pendingAttachments } from '../../signals/ui'

export function bindWorkspaceDraft(port: InputDraftPort, tabId: string, el: HTMLTextAreaElement | null,
  setHasText: (value: boolean) => void): () => void {
  let applying = false
  let loaded = false
  let last: ReturnType<typeof current> | undefined
  const current = () => ({ text: el?.value ?? '', attachments: pendingAttachments.value })
  function flush(): void {
    if (!loaded || applying) return
    const value = current()
    if (value.text === last?.text && value.attachments === last.attachments) return
    last = value
    port.save(tabId, value)
  }
  if (el) { el.value = ''; el.readOnly = true }
  setHasText(false)
  pendingAttachments.value = []
  const unwatch = port.watch(tabId, value => {
    applying = true
    loaded = true
    if (el) { el.value = value.text; el.readOnly = false }
    pendingAttachments.value = value.attachments
    last = value
    setHasText(!!value.text.trim())
    el?.dispatchEvent(new Event('input', { bubbles: true }))
    applying = false
  })
  const unsubscribe = pendingAttachments.subscribe(flush)
  el?.addEventListener('input', flush)
  // Every input is saved at once; this is for a field changed without one. `pagehide` listeners
  // run in the order they were added, so the connection may be closed by now.
  window.addEventListener('pagehide', flush, true)
  return () => {
    flush()
    unwatch(); unsubscribe()
    el?.removeEventListener('input', flush)
    window.removeEventListener('pagehide', flush, true)
    if (el) el.readOnly = false
  }
}
