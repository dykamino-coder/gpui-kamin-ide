// Reveal a disclosure inside the scrolling session menu without moving focus.
import { useLayoutEffect, useRef } from 'preact/hooks'

export function useMenuSection(open: boolean, ready = true) {
  const section = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const item = section.current
    if (!open || !item) return
    const menu = item.closest('.session-actions')
    const tall = menu && item.offsetHeight > menu.clientHeight
    item.scrollIntoView?.({ block: tall ? 'start' : 'nearest' })
  }, [open, ready])
  return section
}
