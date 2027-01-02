// Chat actions may release the keyboard. Incoming requests must never take
// it from an active editor, a menu, or a field on another card.
import { activeTabId, tabs } from '../signals/tabs'
import { putTyped } from './typed-text'

function available(node: Element | null): node is HTMLElement {
  return node instanceof HTMLElement && node !== document.body && node.isConnected &&
    !node.matches(':disabled') && !node.closest('[inert],[hidden]')
}

// What was typed before the page had the keyboard comes as text without a key.
export const letter = (e: KeyboardEvent): boolean =>
  (e.key.length === 1 || e.key === 'Unidentified') && !e.ctrlKey && !e.altKey && !e.metaKey

// In Zen a draft or an attachment can keep both lines visible. Only an
// actual edit or press counts. The shell changes the switch number on a
// deliberate press, never when the same card comes back into view.
function switchNumber(): number {
  return (window as Window & { __kaminWriterSwitch?: number }).__kaminWriterSwitch ?? 0
}

// Store only a departure from the last switch. A negative number means
// Chat, a positive one Console. Zero follows the currently visible view.
function writerKey(tab: string): string {
  return 'bridge-writer:' + tab
}

export function choseField(tab: string): boolean {
  const turn = switchNumber()
  try {
    if (localStorage.getItem(writerKey(tab)) === String(turn)) return turn >= 0
  } catch { /* Use the switch when storage is unavailable. */ }
  return turn < 0
}

export function rememberWriter(tab: string, field: boolean): void {
  if (field === choseField(tab)) return
  const turn = switchNumber()
  try {
    if (field === (turn < 0)) localStorage.removeItem(writerKey(tab))
    else localStorage.setItem(writerKey(tab), String(turn))
  } catch { /* The current caret still belongs to the person. */ }
}

function recordWriter(event: Event): void {
  const tab = activeTabId.peek()
  const at = event.target
  if (!tab || 'draftRestore' in event || !(at instanceof Element) || at.closest('[inert]')) return
  const before = choseField(tab)
  if (at.id === 'prompt-input') rememberWriter(tab, true)
  else if (at.closest('[data-chat-console]')) rememberWriter(tab, false)
  if (event.type === 'pointerdown' && choseField(tab) !== before) writerChanged()
}

export function chatWriter(): HTMLElement | null {
  if (document.querySelector('[aria-modal="true"]')) return null
  const input = document.getElementById('prompt-input')
  const consoleLine = document.querySelector('[data-chat-console] textarea')
  if (!available(input) || input.matches('textarea[readonly]')) return available(consoleLine) ? consoleLine : null
  if (!available(consoleLine) || !consoleLine.closest('[data-chat-console="zen"]')) return input
  const tab = activeTabId.peek()
  return tab && choseField(tab) ? input : consoleLine
}

/** Zen shows the other line in a moment: the console is still starting, or the
 * field is still behind it. The program says which one it is before the page
 * draws it. A console that cannot come leaves the field. */
function writerComes(writer: HTMLElement): boolean {
  const mode = (window as Window & { __kaminConsoleMode?: boolean }).__kaminConsoleMode
  const tab = activeTabId.peek()
  if (mode === undefined || !tab) return false
  const inConsole = !!writer.closest('[data-chat-console="zen"]')
  if (!mode) return inConsole
  return !inConsole && !choseField(tab) && !document.querySelector('[data-no-console]')
}

/** What decides about the line has changed: the program may ask again now. */
export function writerChanged(): void {
  (window as Window & { __kaminLine?: () => void }).__kaminLine?.()
}

const nothingOver = (): boolean => !document.querySelector('[aria-modal="true"]') &&
  ![...document.querySelectorAll('[role="dialog"], [role="menu"]')].some(open => !open.closest('[inert]'))

export function writerFree(): boolean {
  return !available(document.activeElement) && nothingOver()
}

/** A press on the text or on a button of the chat leaves the keyboard without a
 * line. The next letter is for this chat all the same, and comes after its key
 * to the line that has the keyboard then. Space scrolls and presses a button. */
function strayLetter(event: KeyboardEvent): void {
  if (!letter(event) || event.key === ' ' || event.defaultPrevented || event.isComposing) return
  const at = document.activeElement
  if (available(at) && (!at.closest('[data-chat-column]') || at.matches('input,textarea,select,[contenteditable=true]'))) return
  if (nothingOver()) chatWriter()?.focus({ preventScroll: true })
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
    const tab = activeTabId.peek()
    const session = tabs.peek().find(t => t.id === tab)?.nativeSessionId
    if (!session || !(event instanceof CustomEvent) || event.detail !== session) return
    if (document.activeElement?.closest('[role=menu],[role=dialog],dialog,.session-actions')) return
    resumeChat()
  }
  const find = (event: Event) => {
    if (!(event instanceof CustomEvent) || !event.detail) return
    const writer = chatWriter()
    if (!writer) return
    const active = document.activeElement
    const title = active?.matches('.session-title:not([aria-expanded=true])')
    // A field can still have the page's initial caret as a console appears.
    // A name or search field may keep focus but cannot take the letters.
    if (writerFree() || title || active?.matches('#prompt-input,.xterm-helper-textarea,[data-chat-console] textarea')) {
      // No answer: the program asks again, and the text waits there.
      if (writerComes(writer)) return
      writer.focus({ preventScroll: true })
      if (document.activeElement !== writer) return
    }
    if (available(document.activeElement)) event.detail.line = document.activeElement === writer
  }
  const put = (event: Event) => {
    if (!(event instanceof CustomEvent) || !event.detail) return
    event.detail.has = putTyped(event.detail.chat, event.detail.text, () => {
      const answer: { line?: boolean } = {}
      find(new CustomEvent('kamin-find-writer', { detail: answer }))
      return answer.line === undefined ? undefined : answer.line ? document.activeElement : null
    })
    const tab = activeTabId.peek()
    if (tab && event.detail.has) rememberWriter(tab, !document.activeElement?.closest('[data-chat-console]'))
  }
  document.addEventListener('pointerdown', recordWriter, true)
  document.addEventListener('input', recordWriter, true)
  document.addEventListener('keydown', strayLetter)
  window.addEventListener('kamin-put-text', put)
  window.addEventListener('kamin-find-writer', find)
  window.addEventListener('kamin-resume-chat', resume)
  return () => {
    document.removeEventListener('pointerdown', recordWriter, true)
    document.removeEventListener('input', recordWriter, true)
    document.removeEventListener('keydown', strayLetter)
    window.removeEventListener('kamin-put-text', put)
    window.removeEventListener('kamin-find-writer', find)
    window.removeEventListener('kamin-resume-chat', resume)
  }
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
