// The program kept what was typed while this chat was not on the screen yet. It is
// put where the person writes in the chat, and only who put it there says so.
import { activeTabId, tabs } from '../signals/tabs'
import { terminalRegistry } from '../signals/terminal-registry'

/** `chat`: the session it was typed for. True once the text stands in the line
 * `writer`, false when it cannot; undefined: this chat is not known here yet. */
export function putTyped(chat: string, text: string, writer: () => Element | null | undefined): boolean | undefined {
  const tab = activeTabId.peek()
  const session = tabs.peek().find(t => t.id === tab)?.nativeSessionId
  if (!tab || !session || document.hidden) return undefined
  if (session !== chat) return false
  const line = writer()
  if (!line) return line === undefined ? undefined : false
  if (!line.closest('.xterm')) return line instanceof HTMLTextAreaElement && insertTyped(line, text)
  // Every new line is an Enter there, and Enter is never carried out later.
  const terminal = terminalRegistry.get(tab)?.terminal
  if (!terminal || text.includes('\n')) return false
  terminal.input(text)
  return true
}

/** At the caret of the field that has the keyboard. */
export function insertTyped(field: HTMLTextAreaElement, text: string): boolean {
  const before = field.value
  // As typed: with its place in the history of the field.
  if (!document.execCommand?.('insertText', false, text)) {
    field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end')
    field.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }))
  }
  return field.value !== before
}
