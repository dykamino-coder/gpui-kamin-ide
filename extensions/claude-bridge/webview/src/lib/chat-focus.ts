// Chat actions may release the keyboard. Incoming requests must never take
// it from an active editor, a menu, or a field on another card.
import { activeTabId } from '../signals/tabs'

export function focusUnclaimed(field: HTMLElement | null): void {
  if (!field) return
  const doc = field.ownerDocument
  if (!doc.activeElement || doc.activeElement === doc.body) field.focus({ preventScroll: true })
}

/** Call synchronously with the click, before an acknowledgement can arrive.
 * A later reply or tab switch must never move focus. */
export function returnToMessage(tabId: string): void {
  if (typeof document === 'undefined' || activeTabId.peek() !== tabId) return
  document.getElementById('prompt-input')?.focus({ preventScroll: true })
}
