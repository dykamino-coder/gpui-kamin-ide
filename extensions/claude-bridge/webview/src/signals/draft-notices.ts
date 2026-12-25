// What happened to a tab's draft: why a message came back, or an attachment it
// could not keep. Until dismissed, or until the input is sent or emptied.
import { signal } from '@preact/signals'

export const draftNotices = signal<ReadonlyMap<string, string>>(new Map())

export function setDraftNotice(tabId: string, text: string | undefined): void {
  const next = new Map(draftNotices.peek())
  if (text) next.set(tabId, text)
  else next.delete(tabId)
  draftNotices.value = next
}
