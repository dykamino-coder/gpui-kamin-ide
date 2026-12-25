import type { ComponentChildren, JSX } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import styles from './ModelDropdown.module.css'

/** Gap between a submenu and the viewport edge, px. */
const EDGE = 4

/** A screen too narrow for a menu and a submenu side by side opens the
 *  submenu in place, under its row. */
export function submenuInline(width = typeof window === 'undefined' ? Infinity : window.innerWidth): boolean {
  return width < 600
}

interface Props {
  open: boolean
  inline: boolean
  label: string
  children: ComponentChildren
}

/** The second level of a two-level menu. Side by side it is fixed next to the
 *  menu, at its row, kept on screen (the other side when the right has no
 *  room, shifted up at the bottom); inline it follows the row. */
export function SubmenuPanel({ open, inline, label, children }: Props): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const panel = ref.current
    if (!open || inline || !panel) return
    const row = panel.previousElementSibling as HTMLElement | null
    // The first-level menu: the panel is a `.perm-menu` itself, so look above it.
    const menu = panel.parentElement?.closest('.perm-menu') as HTMLElement | null
    if (!row || !menu) return
    function place(): void {
      const rowRect = row!.getBoundingClientRect()
      const menuRect = menu!.getBoundingClientRect()
      panel!.style.maxHeight = `${window.innerHeight - 2 * EDGE}px`
      const { width, height } = panel!.getBoundingClientRect()
      let left = menuRect.right - 1
      if (left + width > window.innerWidth - EDGE) left = menuRect.left - width + 1
      panel!.style.left = `${Math.max(EDGE, left)}px`
      const top = Math.min(rowRect.top, window.innerHeight - EDGE - height)
      panel!.style.top = `${Math.max(EDGE, top)}px`
    }
    place()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    ro?.observe(panel)
    window.addEventListener('resize', place)
    // The first level scrolls under a fixed panel: follow its row. The panel's
    // own scroll is not a reason to move it.
    function onScroll(event: Event): void {
      if (event.target instanceof Node && panel!.contains(event.target)) return
      place()
    }
    document.addEventListener('scroll', onScroll, true)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [open, inline])

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      hidden={!open}
      class={inline ? styles.submenuInline : `perm-menu${open ? ' visible' : ''} ${styles.submenu}`}
    >
      {children}
    </div>
  )
}
