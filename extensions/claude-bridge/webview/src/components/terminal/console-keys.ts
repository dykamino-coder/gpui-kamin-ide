//! The keyboard follows the line the person sees: that of the console or the field.
import { useLayoutEffect, useRef } from 'preact/hooks'
import { chatWriter, writerFree } from '../../lib/chat-focus'

function marked(): boolean {
  const marks = document.getSelection()
  return !!marks && !marks.isCollapsed && !marks.anchorNode?.parentElement?.closest('[inert]')
}

// What was typed before the page had the keyboard comes as text without a key.
const letter = (e: KeyboardEvent) =>
  (e.key.length === 1 || e.key === 'Unidentified') && !e.ctrlKey && !e.altKey && !e.metaKey

/** `drawn`: the console of the engine is on the page. `ready`: its line is
 * ready for input. `log`: it only shows, one writes in the field.
 *
 * In Zen every chat is a page of its own, and most of them do not have the
 * keyboard. Such a page takes nothing: it waits until it is given to it. */
export function useKeysOfLine(drawn: boolean, ready: boolean, log: boolean): void {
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
    const live = drawn && ready && !log
    if (!live && !back && !(drawn && log)) return

    let starting = live
    let timer: ReturnType<typeof setTimeout> | undefined
    const give = () => {
      if (pressed.current || !document.hasFocus() || marked()) return
      // The page may have focused the field while the console was starting.
      const initialCaret = starting && document.activeElement?.id === 'prompt-input'
      starting = false
      if (writerFree() || initialCaret) chatWriter()?.focus({ preventScroll: true })
    }
    // What closes lets go of the keyboard before it gives it back.
    const soon = () => {
      clearTimeout(timer)
      timer = setTimeout(give)
    }
    // The letter itself comes after this, to the line that has the keyboard then.
    const key = (e: KeyboardEvent) => {
      if (!letter(e)) return
      if (writerFree() || (log && (e.target as Element).closest?.('.xterm'))) {
        chatWriter()?.focus({ preventScroll: true })
      }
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

    if (live || back) {
      window.addEventListener('focus', soon)
      document.addEventListener('focusin', taken)
      document.addEventListener('focusout', soon)
      document.addEventListener('pointerup', soon, true)
      document.addEventListener('pointercancel', soon, true)
      give()
    }
    if (!back) document.addEventListener('keydown', key, true)
    return stop
  }, [drawn, ready, log])
}