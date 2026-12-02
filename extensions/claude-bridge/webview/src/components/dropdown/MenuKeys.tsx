import type { ComponentChildren, JSX } from 'preact'
import { useEffect, useRef } from 'preact/hooks'

interface Props {
  open: boolean
  /** Opens a row's submenu (its `data-menu-row` key), or closes it (null). */
  onExpand: (key: string | null) => void
  children: ComponentChildren
}

const ROW = '[data-menu-row]'
const ITEM = '[data-menu-item]:not([aria-disabled="true"])'

function step(list: HTMLElement[], from: Element | null, delta: number): HTMLElement | undefined {
  if (!list.length) return undefined
  const index = from ? list.indexOf(from as HTMLElement) : -1
  return list[(index + delta + list.length) % list.length]
}

/** Keyboard of a two-level menu: ↑/↓ move between rows or between a
 *  submenu's items, → / Enter / Space open a row's submenu and enter it,
 *  ← / Esc leave the submenu for its row (Esc on a row closes the menu, as the
 *  dropdown does), Enter / Space pick an item. Focus starts on the first row. */
export function MenuKeys({ open, onExpand, children }: Props): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (open) ref.current?.querySelector<HTMLElement>(ROW)?.focus({ preventScroll: true })
  }, [open])

  function enter(row: HTMLElement): void {
    onExpand(row.dataset.menuRow ?? null)
    // The submenu renders on the next frame.
    setTimeout(() => {
      const panel = row.nextElementSibling as HTMLElement | null
      panel?.querySelector<HTMLElement>(ITEM)?.focus({ preventScroll: true })
    }, 0)
  }

  function onKeyDown(event: KeyboardEvent): void {
    const root = ref.current
    const active = document.activeElement as HTMLElement | null
    if (!root || !active || !root.contains(active)) return
    const row = active.matches(ROW) ? active : null
    if (row) {
      const rows = [...root.querySelectorAll<HTMLElement>(ROW)]
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        step(rows, row, event.key === 'ArrowDown' ? 1 : -1)?.focus()
      } else if (event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ') {
        enter(row)
      } else return
      event.preventDefault()
      return
    }
    const panel = active.closest<HTMLElement>('[role="menu"]')
    const owner = panel?.previousElementSibling as HTMLElement | null
    if (!panel || !owner?.matches(ROW)) return
    const items = [...panel.querySelectorAll<HTMLElement>(ITEM)]
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      step(items, active, event.key === 'ArrowDown' ? 1 : -1)?.focus()
    } else if (event.key === 'Enter' || event.key === ' ') {
      active.click()
    } else if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      onExpand(null)
      owner.focus()
      // Esc leaves the submenu only, not the whole menu.
      event.stopPropagation()
    } else return
    event.preventDefault()
  }

  return (
    <div ref={ref} role="menu" aria-orientation="vertical" onKeyDown={onKeyDown}>
      {children}
    </div>
  )
}
