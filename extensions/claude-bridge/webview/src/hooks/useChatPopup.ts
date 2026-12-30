// Measure the chat column, which can be shorter than the browser viewport.
import type { RefObject } from 'preact'
import { useLayoutEffect } from 'preact/hooks'

// Native tabs and window actions are composited above the page, even above a fixed menu.
export function composerHeader(element: Element) {
  return element.closest('.input-bar')?.parentElement?.querySelector(':scope > .chat-header')
}

export function useChatPopup(open: boolean, popup: RefObject<HTMLElement | null>, edge: 'header' | 'composer') {
  useLayoutEffect(() => {
    const element = popup.current
    if (!open || !element) return
    const anchor = element.closest(edge === 'header' ? '.chat-header' : '.input-bar')
    const column = anchor?.parentElement
    if (!anchor || !column) return

    const header = edge === 'composer' ? composerHeader(anchor) : null
    const input = edge === 'composer' ? anchor.querySelector('.input-wrapper') : null
    const feed = window.__kaminFeedEdges ? column.querySelector<HTMLElement>('.chat-panel') : null
    const place = () => {
      const bounds = column.getBoundingClientRect()
      const bar = anchor.getBoundingClientRect()
      // Notices above the input may be covered, the field and its caret may not.
      const top = input?.getBoundingClientRect().top ?? bar.top
      if (input) element.style.bottom = (bar.bottom - top) + 'px'
      let room = edge === 'header'
        ? Math.min(window.innerHeight, bounds.bottom) - bar.bottom
        : top - Math.max(0, bounds.top, header?.getBoundingClientRect().bottom ?? 0)
      // The native fade applies to the composited page. Place the popup
      // inside the safe part of the feed even when scrolled to either end.
      if (feed) {
        const inset = parseFloat(feed.style.scrollPaddingBlock) || 0
        const rect = feed.getBoundingClientRect()
        const from = Math.max(edge === 'header' ? bar.bottom : top - room, rect.top + inset)
        const to = Math.min(edge === 'header' ? bar.bottom + room : top, rect.bottom - inset)
        if (edge === 'header') element.style.marginTop = String(from - bar.bottom) + 'px'
        else element.style.marginBottom = String(top - to) + 'px'
        room = to - from
      }
      element.style.setProperty('--chat-popup-room', Math.max(0, Math.floor(room)) + 'px')
    }
    place()
    // A multiline prompt or a wrapping header can grow without a window resize.
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null
    observer?.observe(anchor)
    observer?.observe(column)
    if (feed) observer?.observe(feed)
    if (header) observer?.observe(header)
    if (input) observer?.observe(input)
    window.addEventListener('resize', place)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [open, popup, edge])
}
