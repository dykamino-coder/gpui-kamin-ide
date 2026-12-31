import { createContext, type ComponentChildren, type JSX } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { composerHeader } from '../../hooks/useChatPopup'
import styles from './ModelDropdown.module.css'

/** Gap between a submenu and the viewport edge, px. */
const EDGE = 4

// A level may open on hover only if the whole panel fits beside its
// parent. Otherwise the first click belongs to the row, never to a model.
const WIDTH = 320
export const SubmenuLeft = createContext<number | null>(null)

export function submenuLeft(left: number, width: number, viewport: number): number | null {
  const right = left + width
  if (right + WIDTH <= viewport - EDGE) return right
  if (left - WIDTH >= EDGE) return left - WIDTH
  return null
}

interface Props {
  open: boolean
  left: number | null
  label: string
  children: ComponentChildren
}

/** The second level of a two-level menu. Side by side it is fixed next to the
 *  menu, at its row, kept on screen (the other side when the right has no
 *  room, shifted up at the bottom); inline it follows the row. */
export function SubmenuPanel({ open, left, label, children }: Props): JSX.Element {
  const inline = left === null
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const panel = ref.current
    if (!open || !panel) return
    if (inline) {
      panel.firstElementChild?.scrollIntoView?.({ block: 'nearest' })
      return
    }
    const header = composerHeader(panel)
    const row = panel.previousElementSibling as HTMLElement | null
    if (!row) return
    function place(): void {
      const rowRect = row!.getBoundingClientRect()
      const start = Math.max(0, header?.getBoundingClientRect().bottom ?? 0)
      panel!.style.maxHeight = `${Math.max(0, window.innerHeight - start - 2 * EDGE)}px`
      const { height } = panel!.getBoundingClientRect()
      const top = Math.min(rowRect.top, window.innerHeight - EDGE - height)
      panel!.style.top = `${Math.max(start + EDGE, top)}px`
    }
    place()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    ro?.observe(panel)
    if (header) ro?.observe(header)
    window.addEventListener('resize', place)
    // The first level scrolls under a fixed panel: follow its row. The panel's
    // own scroll is not a reason to move it.
    function onScroll(event: Event): void {
      if (event.target instanceof Node && panel!.contains(event.target)) return
      place()
    }
    document.addEventListener('scroll', onScroll, true)
    return () => {
      panel.style.removeProperty('top')
      panel.style.removeProperty('max-height')
      ro?.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [open, inline])

  return (
    <div
      ref={ref}
      style={left === null ? undefined : { left: left + 'px', width: WIDTH + 'px' }}
      role="menu"
      aria-label={label}
      hidden={!open}
      class={inline ? styles.submenuInline : `perm-menu${open ? ' visible' : ''} ${styles.submenu}`}
    >
      {children}
    </div>
  )
}
