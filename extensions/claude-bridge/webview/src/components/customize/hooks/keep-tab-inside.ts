const FOCUSABLE = 'input:not([disabled]),button:not([disabled]),[href],[tabindex]:not([tabindex="-1"])'

/** Tab walks round a modal dialog and never leaves it. */
export function keepTabInside(event: KeyboardEvent, dialog: HTMLElement): void {
  if (event.key !== 'Tab') return
  const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => el.offsetParent !== null)
  const active = document.activeElement
  const [first, last] = [focusable[0] ?? dialog, focusable.at(-1) ?? dialog]
  const outside = active === dialog || !dialog.contains(active)
  if (!outside && active !== (event.shiftKey ? first : last)) return
  event.preventDefault()
  ;(event.shiftKey ? last : first).focus()
}
