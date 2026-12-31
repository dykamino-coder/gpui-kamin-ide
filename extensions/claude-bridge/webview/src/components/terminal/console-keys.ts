//! The keyboard follows the line the person sees: that of the console or the field.
import { useLayoutEffect, useRef } from 'preact/hooks'

/** Nothing of the page has the keyboard: a menu, a dialog or a name that is
 * being changed keeps it. What is inert only looks as if it had it. */
function free(): boolean {
  const at = document.activeElement
  if (at && at !== document.body && !at.closest('[inert]')) return false
  return ![...document.querySelectorAll('[role="dialog"], [role="menu"]')].some(open => !open.closest('[inert]'))
}

function marked(): boolean {
  const marks = document.getSelection()
  return !!marks && !marks.isCollapsed && !marks.anchorNode?.parentElement?.closest('[inert]')
}

// What was typed before the page had the keyboard comes as text without a key.
const letter = (e: KeyboardEvent) =>
  (e.key.length === 1 || e.key === 'Unidentified') && !e.ctrlKey && !e.altKey && !e.metaKey

/** `drawn`: the console of the engine is on the page. `full`: its line is the
 * only one, the field is away. `log`: it only shows, one writes in the field.
 *
 * In Zen every chat is a page of its own, and most of them do not have the
 * keyboard. Such a page takes nothing: it waits until it is given to it. */
export function useKeysOfLine(body: { current: HTMLElement | null }, drawn: boolean, full: boolean, log: boolean): void {
  const left = useRef(false)
  const pressed = useRef(false)
  // The console may come in the middle of a selection.
  useLayoutEffect(() => {
    const press = () => { pressed.current = true }
    const release = () => { pressed.current = false }
    document.addEventListener('pointerdown', press, true)
    document.addEventListener('pointerup', release, true)
    document.addEventListener('pointercancel', release, true)
    return () => {
      document.removeEventListener('pointerdown', press, true)
      document.removeEventListener('pointerup', release, true)
      document.removeEventListener('pointercancel', release, true)
    }
  }, [])
  useLayoutEffect(() => {
    const at = document.activeElement
    const back = !drawn && left.current && !(at?.id === 'prompt-input' && !at.closest('[inert]'))
    left.current = drawn
    if (!full && !back && !(drawn && log)) return

    let timer: ReturnType<typeof setTimeout> | undefined
    const line = () => body.current?.querySelector<HTMLElement>(full ? '.xterm-helper-textarea' : '#prompt-input')
    const give = () => {
      if (!pressed.current && document.hasFocus() && free() && !marked()) line()?.focus({ preventScroll: true })
    }
    // What closes lets go of the keyboard before it gives it back.
    const soon = () => {
      clearTimeout(timer)
      timer = setTimeout(give)
    }
    // The letter itself comes after this, to the line that has the keyboard then.
    const key = (e: KeyboardEvent) => {
      const lost = full ? free() : (e.target as Element).closest?.('.xterm')
      if (lost && letter(e)) line()?.focus({ preventScroll: true })
    }
    const stop = () => {
      clearTimeout(timer)
      window.removeEventListener('focus', soon)
      document.removeEventListener('focusin', taken)
      document.removeEventListener('focusout', soon)
      document.removeEventListener('pointerup', soon, true)
      document.removeEventListener('pointercancel', soon, true)
      document.removeEventListener('keydown', key, true)
    }
    // Back in the chat: once, then it is a chat like any other.
    const taken = () => { if (back) stop() }

    if (full || back) {
      window.addEventListener('focus', soon)
      document.addEventListener('focusin', taken)
      document.addEventListener('focusout', soon)
      document.addEventListener('pointerup', soon, true)
      document.addEventListener('pointercancel', soon, true)
      give()
    }
    if (!back) document.addEventListener('keydown', key, true)
    return stop
  }, [drawn, full, log])
}