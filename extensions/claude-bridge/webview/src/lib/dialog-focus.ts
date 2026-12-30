import { useLayoutEffect } from 'preact/hooks'

interface Ref { readonly current: HTMLElement | null }

/** The open dialogs, the last one on top: only it holds the focus. */
const openDialogs: Ref[] = []

// Only the ancestors of the top dialog remain interactive. A second
// dialog may be a sibling of the first, or mounted inside its subtree.
const isolated = new Set<HTMLElement>()
function isolate(): void {
  for (const node of isolated) node.inert = false
  isolated.clear()
  let node = openDialogs.at(-1)?.current
  while (node && node !== document.body && node.parentElement) {
    for (const child of node.parentElement.children) {
      if (child === node || !(child instanceof HTMLElement) || child.inert) continue
      child.inert = true
      isolated.add(child)
    }
    node = node.parentElement
  }
}

function usable(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.isConnected && element !== document.body
}

const CONTROLS = 'input:not([disabled]),button:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[href],[tabindex]:not([tabindex="-1"])'

/** Tab goes round the dialog's controls. Left to the browser it goes from the
 *  last one to nothing, and never comes to those before it. */
function tabRound(dialog: HTMLElement, event: KeyboardEvent): void {
  const controls = [...dialog.querySelectorAll<HTMLElement>(CONTROLS)].filter(el => el.checkVisibility?.() ?? true)
  const at = controls.indexOf(document.activeElement as HTMLElement)
  if (at !== -1 && at !== (event.shiftKey ? 0 : controls.length - 1)) return
  event.preventDefault()
  controls.at(event.shiftKey ? -1 : 0)?.focus()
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
    isolate()
    const outside = () => openDialogs.at(-1) === dialog && dialog.current !== null && !dialog.current.contains(document.activeElement)
    const hold = () => { if (outside()) (first.current ?? dialog.current)?.focus() }
    const onKeyDown = (event: KeyboardEvent) => {
      const away = outside()
      if (away) hold()
      if (event.key === 'Tab' && !away && openDialogs.at(-1) === dialog && dialog.current) tabRound(dialog.current, event)
      // Escape goes on to the dialog's layer (escape-router).
      if (!away || event.key === 'Escape') return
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
      isolate()
      if (!top) return
      for (const target of [previous, document.getElementById('prompt-input')]) {
        if (!usable(target)) continue
        target.focus()
        if (document.activeElement === target) return
      }
    }
  }, [open])
}
