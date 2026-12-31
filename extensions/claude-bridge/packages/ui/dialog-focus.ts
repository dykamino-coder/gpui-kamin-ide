// The stack is shared by all non-native dialogs in a document. Only the
// topmost one owns the keyboard, including after the window regains focus.
interface Ref { readonly current: HTMLElement | null }

const stack: Ref[] = []
let locks = 0
let previousOverflow = ''

// Only the ancestors of the top dialog remain interactive. A second
// dialog may be a sibling of the first, or mounted inside its subtree.
const isolated = new Set<HTMLElement>()
function isolate(): void {
  for (const node of isolated) node.inert = false
  isolated.clear()
  let node = stack.at(-1)?.current
  while (node && node !== document.body && node.parentElement) {
    for (const child of node.parentElement.children) {
      if (child === node || !(child instanceof HTMLElement) || child.inert) continue
      child.inert = true
      isolated.add(child)
    }
    node = node.parentElement
  }
}

function tabRound(dialog: HTMLElement, event: KeyboardEvent) {
  const controls = Array.from(dialog.querySelectorAll<HTMLElement>(
    'input,button,select,textarea,summary,[href],[tabindex],[contenteditable=true]',
  )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled,input[type=hidden]') &&
    !el.closest('[hidden],[inert]') && (el.checkVisibility?.() ?? true))
  const at = controls.indexOf(document.activeElement as HTMLElement)
  if (at !== -1 && at !== (event.shiftKey ? 0 : controls.length - 1)) return
  event.preventDefault()
  const target = controls.at(event.shiftKey ? -1 : 0) ?? dialog
  target.focus()
}

export function bindDialogFocus(dialog: Ref, options: {
  initial?: () => HTMLElement | null
  fallback?: () => HTMLElement | null
  lockScroll?: boolean
} = {}): () => void {
  const previous = document.activeElement
  if (options.lockScroll && locks++ === 0) {
    previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
  }
  stack.push(dialog)
  isolate()
  const top = () => stack.at(-1) === dialog
  const outside = () => top() && dialog.current !== null && !dialog.current.contains(document.activeElement)
  const hold = () => {
    if (!outside()) return
    options.initial?.()?.focus()
    if (outside()) dialog.current?.focus()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (!top()) return
    if (!outside()) {
      if (event.key === 'Tab' && dialog.current) tabRound(dialog.current, event)
      return
    }
    // CEF may have assigned focus to the composer while the page was hidden.
    // Reclaim the key before it reaches a field behind the dialog.
    hold()
    if (event.key !== 'Escape') {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  hold()
  document.addEventListener('focusin', hold)
  document.addEventListener('visibilitychange', hold)
  document.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('focus', hold)
  return () => {
    const index = stack.indexOf(dialog)
    if (index < 0) return
    document.removeEventListener('focusin', hold)
    document.removeEventListener('visibilitychange', hold)
    document.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('focus', hold)
    if (options.lockScroll && --locks === 0) document.body.style.overflow = previousOverflow
    const restore = top()
    stack.splice(index, 1)
    isolate()
    if (!restore) return
    for (const target of [previous, stack.at(-1)?.current, options.fallback?.()]) {
      if (!(target instanceof HTMLElement) || !target.isConnected || target === document.body) continue
      target.focus()
      if (document.activeElement === target) break
    }
  }
}
