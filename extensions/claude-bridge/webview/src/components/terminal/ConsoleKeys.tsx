import { useLayoutEffect, useRef } from 'preact/hooks'
import { useBridge } from '../../hooks/useBridge'
import { focusUnclaimed } from '../../lib/chat-focus'
import { askHost } from '../../lib/page-shown'
import { TextArea } from '../ui/Field'
import styles from './ConsoleKeys.module.css'

const hasKeys = () => !!document.activeElement?.matches('[data-console-keys]')

/** The line of the console is there: it takes over what the unseen one kept. */
export function takeConsoleKeys(focus: () => void): void {
  if (hasKeys()) focus()
}

/** The line of the console goes away with the keyboard in it. */
export function keepConsoleKeys(line: Element): void {
  if (line.contains(document.activeElement)) document.querySelector<HTMLElement>('[data-console-keys]')?.focus()
}

/** The console the person has chosen has the keyboard, with or without a line of
 * its own: the first of them that can be written in takes it. */
export function focusConsole(): void {
  for (const line of document.querySelectorAll<HTMLElement>('[data-chat-console] textarea')) {
    line.focus({ preventScroll: true })
    if (document.activeElement === line) return
  }
}

/** A console that is starting, has ended or is not loaded yet has no line. This
 * unseen one has the keyboard meanwhile. What is typed goes on at once: the host
 * knows whether the CLI can take it, and else puts it into the draft of the chat.
 * It stands behind the console, so a line of the console is found before it. */
export function ConsoleKeys({ tabId }: { tabId: string }) {
  const bridge = useBridge()
  const line = useRef<HTMLDivElement>(null)
  // A press on a console that only shows something means the console as well. What
  // is marked there stays marked, and a finger does not call the keyboard.
  useLayoutEffect(() => {
    const panel = line.current?.parentElement
    const pressed = (event: PointerEvent) => {
      if (event.button || event.pointerType === 'touch' || !document.getSelection()?.isCollapsed) return
      focusUnclaimed(line.current?.querySelector('textarea') ?? null)
    }
    panel?.addEventListener('click', pressed)
    return () => panel?.removeEventListener('click', pressed)
  }, [])
  const send = (keys: string) => askHost(() => bridge.sendInput(tabId, keys))
  const pass = (field: HTMLTextAreaElement) => {
    // Whoever puts text here looks whether the field has it (`typed-text.ts`).
    queueMicrotask(() => {
      const text = field.value
      field.value = ''
      // A new line in a pasted text is not an Enter.
      if (text) send(text.includes('\n') ? `\x1b[200~${text}\x1b[201~` : text)
    })
  }
  return (
    <div ref={line} class={styles.keys} data-chat-console="">
      <TextArea data-console-keys="" aria-label="Console input" tabIndex={-1} spellcheck={false} autocomplete="off"
        onInput={event => { if (!event.isComposing) pass(event.currentTarget) }}
        onCompositionEnd={event => pass(event.currentTarget)}
        onKeyDown={event => {
          if (event.isComposing) return
          // An Enter is never carried out later, in a console the person does not see yet.
          if (event.key === 'Enter') event.preventDefault()
          else if (event.key === 'Backspace') send('\x7f')
        }} />
    </div>
  )
}
