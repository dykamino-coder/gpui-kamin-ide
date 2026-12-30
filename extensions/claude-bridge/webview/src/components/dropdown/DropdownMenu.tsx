import type { JSX, RefObject } from 'preact'
import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { composerHeader } from '../../hooks/useChatPopup'
import { SubmenuLeft, submenuLeft } from './SubmenuPanel'

interface DropdownMenuProps {
  children: ComponentChildren
  anchorRef: RefObject<HTMLElement | null>
  open: boolean
  align?: 'left' | 'right'
  placement?: 'above' | 'auto'
}

/** Gap between the menu and the viewport edge / its trigger, px. */
const EDGE = 4

/** Fixed-position menu. Form fields may use the roomier side. The content can change
 *  while it is open (the GPT catalog arrives after the first open), so the
 *  placement is recomputed whenever the menu or the window resizes, and the
 *  height is capped to the room above the trigger: a list taller than that
 *  scrolls inside the menu instead of running off the viewport. */
export function DropdownMenu({ children, anchorRef, open, align = 'left', placement = 'above' }: DropdownMenuProps): JSX.Element {
  const [side, setSide] = useState<number | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!open || !anchorRef.current || !menuRef.current) return
    const trigger = anchorRef.current
    const menu = menuRef.current
    const header = composerHeader(trigger)
    const field = trigger.closest<HTMLElement>('[data-field]')

    function place(): void {
      const button = trigger.getBoundingClientRect()
      const start = Math.max(0, header?.getBoundingClientRect().bottom ?? 0)
      // Keep the label and help readable unless that would crowd out the list.
      const box = field?.getBoundingClientRect()
      const roomOutside = box && Math.max(box.top - start, window.innerHeight - box.bottom)
      const rect = box && roomOutside && roomOutside >= 2 * (button.height + EDGE) ? box : button
      if (field) menu.style.setProperty('--menu-anchor', button.width + 'px')
      const above = Math.max(0, rect.top - start - 2 * EDGE)
      const below = Math.max(0, window.innerHeight - rect.bottom - 2 * EDGE)
      const down = placement === 'auto' && below > above
      const room = down ? below : above
      menu.style.setProperty('--menu-width', (window.innerWidth - 2 * EDGE) + 'px')
      menu.style.maxHeight = `${room}px`
      const menuRect = menu.getBoundingClientRect()
      const menuH = Math.min(menuRect.height, room)
      const menuW = menuRect.width || 270

      menu.style.top = `${down ? rect.bottom + EDGE : Math.max(start + EDGE, rect.top - menuH - EDGE)}px`
      menu.style.bottom = 'auto'

      let left = align === 'right' ? rect.right - menuW : rect.left
      if (left + menuW > window.innerWidth - EDGE) left = window.innerWidth - menuW - EDGE
      if (left < EDGE) left = EDGE
      menu.style.left = `${left}px`
      setSide(submenuLeft(left, menuW, window.innerWidth))
    }

    place()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    const scroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(trigger)) place()
    }
    window.addEventListener('scroll', scroll, true)
    ro?.observe(menu)
    if (field) ro?.observe(field)
    if (header) ro?.observe(header)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', scroll, true)
      ro?.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [open, anchorRef, align, placement])

  return (
    <div ref={menuRef} class={`perm-menu${open ? ' visible' : ''}`}>
      <SubmenuLeft.Provider value={side}>{children}</SubmenuLeft.Provider>
    </div>
  )
}
