//! A chat that is not open yet is opened by the host: until then the keyboard
//! is on the button that was pressed. What the person types meanwhile is for
//! that chat, and stands in its field before the first letter that goes there itself.
import { chatWriter, letter, resumeChat } from '../../lib/chat-focus'
import { returnToDraft } from '../../lib/draft-owner'
import { insertTyped } from '../../lib/typed-text'
import { activeTabId } from '../../signals/tabs'

const FIELDS = 'input,textarea,select,[contenteditable=true]'
/** The chat's own tries to take the keyboard are over by then (useAutoFocusOnTabSwitch). */
const SETTLED_MS = 600
const fieldOf = (target: EventTarget | null): Element | null => target instanceof Element ? target.closest(FIELDS) : null

// The palette still covers the chat when it gives the keyboard back.
const isWriter = (target: EventTarget | null): boolean =>
  target instanceof Element && (target.id === 'prompt-input' || target === chatWriter())

/** Call with the press. The answer takes the chat that has opened; without one
 * the text goes to the chat on the screen. */
export function keepTyped(): (chat?: string) => void {
  const from = activeTabId.peek()
  const opener = document.activeElement
  let text = ''
  let chat: string | undefined
  let over = false
  const put = (to: string | null | undefined): void => {
    if (to && text) returnToDraft(to, crypto.randomUUID(), { text, attachments: [] })
    text = ''
  }
  let settled: ReturnType<typeof setTimeout> | undefined
  const end = (): void => {
    over = true
    clearTimeout(settled)
    document.removeEventListener('keydown', key, true)
    document.removeEventListener('focusin', focused, true)
    document.removeEventListener('pointerdown', pressed, true)
  }
  /** A window over the page, the folder to choose for one, or what stands in the panels. */
  function elsewhere(target: EventTarget | null): boolean {
    const modal = document.querySelector('[aria-modal=true]')
    if (modal && !modal.contains(opener)) return true
    return target !== opener && !isWriter(target) && target instanceof Element &&
      !!target.closest('[role=dialog],dialog,.ws-work-area')
  }
  function key(event: KeyboardEvent): void {
    if (elsewhere(event.target)) return
    const field = fieldOf(event.target)
    // The palette has done its work, and gives the keyboard back to the chat that is being left.
    if (field && field !== opener && !(isWriter(field) && activeTabId.peek() === from)) return
    if (letter(event) && event.key.length === 1 && (text || event.key !== ' ')) text += event.key
    else if (text && event.key === 'Backspace') text = text.slice(0, -1)
    // The button must not be pressed again by the text, nor the text be sent unseen.
    else if (!text || event.key !== 'Enter') return
    event.preventDefault()
    event.stopPropagation()
  }
  function focused({ target }: Event): void {
    if (!isWriter(target) || activeTabId.peek() === from) return
    end()
    if (text && target instanceof HTMLTextAreaElement && target.id === 'prompt-input' && insertTyped(target, text)) text = ''
    put(activeTabId.peek())
  }
  /** The person goes on in another field. The chat gets its text when it is there. */
  function pressed({ target }: Event): void {
    if (!fieldOf(target)?.matches(':not([role=dialog] *)')) return
    end()
    if (chat) put(chat)
  }
  document.addEventListener('keydown', key, true)
  document.addEventListener('focusin', focused, true)
  document.addEventListener('pointerdown', pressed, true)
  return (opened) => {
    chat = opened
    if (!opened) end()
    // The chat on the screen was chosen again, or has its keyboard already.
    else if (opened === from) { end(); resumeChat() }
    else if (!over) {
      // A card, another panel or the list may stand where the field would be.
      settled = setTimeout(() => { end(); put(opened) }, SETTLED_MS)
      return
    }
    put(opened ?? activeTabId.peek())
  }
}
