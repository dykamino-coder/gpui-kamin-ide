//! The keyboard goes to the panel the person has chosen: what is typed next is for it.
import { signal } from '@preact/signals'
import type { Panel } from '@kamin/bridge-contracts/workspace-shell'
import { focusConsole } from '../../components/terminal/ConsoleKeys'
import { chatWriter, letter, resumeChat } from '../../lib/chat-focus'
import { activeTabId } from '../../signals/tabs'

/** The panel that is to have it once it is on the screen. */
export const panelKeys = signal<Panel | null>(null)

export function focusPanel(panel: Panel): void {
  if (panel === 'console') return focusConsole()
  const field = panel === 'chat' ? chatWriter() : null
  if (field?.id === 'prompt-input') field.focus({ preventScroll: true })
}

/** A panel was chosen with a click. Whoever goes through the tabs with the
 * keyboard stays there, and a finger does not call the keyboard of the screen. */
export function chosenByClick(event: MouseEvent, panel: Panel): void {
  if (event.detail > 0 && (event as PointerEvent).pointerType !== 'touch') panelKeys.value = panel
}

/** A letter on the tab or the button of the panel that is shown is for this panel.
 * It comes after its key is down, to whatever has the keyboard then. */
export function letterForPanel(event: KeyboardEvent, panel: Panel, shown: boolean): void {
  if (shown && letter(event) && event.key !== ' ') focusPanel(panel)
}

/** The same on the row or the tab of a chat: the press leaves the keyboard there
 * until the chat takes it. A letter that comes before the button is up is for the
 * pressed chat already; whoever only passes a chat with the keyboard chose nothing. */
export function letterForChat(event: KeyboardEvent, chat: string, open: () => void): void {
  const at = event.currentTarget
  if (event.target !== at || !(at instanceof Element) || !letter(event) || event.key === ' ') return
  if (activeTabId.peek() !== chat) {
    if (!at.matches(':active')) return
    open()
  }
  resumeChat()
}
