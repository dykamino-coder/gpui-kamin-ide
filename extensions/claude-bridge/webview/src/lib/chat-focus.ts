// Chat actions may release the keyboard. Incoming requests must never take
// it from an active editor, a menu, or a field on another card.
import { activeTabId } from '../signals/tabs'

function available(node: Element | null): node is HTMLElement {
  return node instanceof HTMLElement && node !== document.body && node.isConnected &&
    !node.matches(':disabled') && !node.closest('[inert],[hidden]')
}

/** In Zen a draft or an attachment can keep the composer visible alongside
 * the live console. With no prior writer, use the selected console. */
export function chatWriter(): HTMLElement | null {
  const input = document.getElementById('prompt-input')
  const consoleLine = document.querySelector('[data-chat-console] textarea')
  if (available(consoleLine) && consoleLine.closest('[data-chat-console="zen"]')) return consoleLine
  if (available(input)) return input
  return available(consoleLine) ? consoleLine : null
}

export function returnTarget(before: Element | null): HTMLElement | null {
  return available(before) ? before : chatWriter()
}

/** A pointer press must not replace the writer with the button before the
 * popup saves its opener. Tab + Enter/Space has no mousedown and keeps it. */
export function keepChatWriter(event: MouseEvent, button = 0): void {
  if (event.button !== button) return
  event.preventDefault()
  if (event.target instanceof Element && event.target.closest('button')?.getAttribute('aria-expanded') === 'true') return
  resumeChat()
}

export function resumeChat(): void {
  const active = document.activeElement
  if (available(active) && active.matches('input,textarea,[contenteditable=true]') &&
    active.closest('.input-bar,[data-chat-console],.chat-header,[role=dialog],dialog')) return
  chatWriter()?.focus({ preventScroll: true })
}

/** Giving a native view the keyboard does not change which DOM element had
 * it. A rename can start with no writer, or with the mouse on the title. */
export function listenForChatReturn(): () => void {
  const resume = (event: Event) => {
    if (!(event instanceof CustomEvent) || event.detail !== activeTabId.peek()) return
    if (document.activeElement?.closest('[role=menu],[role=dialog],dialog,.session-actions')) return
    resumeChat()
  }
  window.addEventListener('kamin-resume-chat', resume)
  return () => window.removeEventListener('kamin-resume-chat', resume)
}

export function focusUnclaimed(field: HTMLElement | null): void {
  if (!field) return
  const doc = field.ownerDocument
  if (!doc.activeElement || doc.activeElement === doc.body) field.focus({ preventScroll: true })
}

/** Remember the opener before the first item takes focus. A pick or Escape
 * returns immediately. On a press outside, let the browser place the caret
 * first, then fill only a focus left on the document. */
export function menuReturn(trigger: HTMLElement | null = null): (outside?: boolean) => void {
  const before = document.activeElement
  const tab = activeTabId.peek()
  const target = () => returnTarget(before) ?? trigger
  return outside => {
    if (activeTabId.peek() !== tab) return
    if (!outside) return target()?.focus({ preventScroll: true })
    setTimeout(() => {
      if (!document.hidden && activeTabId.peek() === tab) focusUnclaimed(target())
    }, 0)
  }
}

/** Call synchronously with the click, before an acknowledgement can arrive.
 * A later reply or tab switch must never move focus. */
export function returnToMessage(tabId: string): void {
  if (typeof document === 'undefined' || activeTabId.peek() !== tabId) return
  document.getElementById('prompt-input')?.focus({ preventScroll: true })
}
