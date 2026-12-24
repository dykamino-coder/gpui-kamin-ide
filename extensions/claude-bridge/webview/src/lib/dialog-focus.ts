import { useLayoutEffect } from 'preact/hooks'

interface Ref { readonly current: HTMLElement | null }

/** The open dialogs, the last one on top: only it holds the focus. */
const openDialogs: Ref[] = []

function usable(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.isConnected && element !== document.body
}

/** Keeps the keyboard in a modal dialog while it is open and gives it back after.
 *  A page without the system focus sends no focus events: a dialog opened at
 *  start loses the focus to the composer's autofocus unnoticed. So the dialog
 *  takes it again when the page is focused or shown, and at a key pressed
 *  outside, which then does nothing there. Closed, it returns the focus to the
 *  element that had it, or to the message box when none did. */
export function useDialogFocus(open: boolean, dialog: Ref, first: Ref = dialog): void {
  useLayoutEffect(() => {
    if (!open) return
    const previous = document.activeElement
    openDialogs.push(dialog)
    const outside = () => openDialogs.at(-1) === dialog && dialog.current !== null && !dialog.current.contains(document.activeElement)
    const hold = () => { if (outside()) (first.current ?? dialog.current)?.focus() }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!outside()) return
      hold()
      // Escape goes on to the dialog's layer (escape-router), Tab to its first control.
      if (event.key === 'Escape' || event.key === 'Tab') return
      event.preventDefault()
      event.stopPropagation()
    }
    hold()
    document.addEventListener('focusin', hold)
    document.addEventListener('visibilitychange', hold)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('focus', hold)
    return () => {
      document.removeEventListener('focusin', hold)
      document.removeEventListener('visibilitychange', hold)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('focus', hold)
      const top = openDialogs.at(-1) === dialog
      openDialogs.splice(openDialogs.indexOf(dialog), 1)
      if (!top) return
      for (const target of [previous, document.getElementById('prompt-input')]) {
        if (!usable(target)) continue
        target.focus()
        if (document.activeElement === target) return
      }
    }
  }, [open])
}