// Measure the chat column, which can be shorter than the browser viewport.
import type { RefObject } from 'preact'
import { useLayoutEffect } from 'preact/hooks'

// In Zen the composer's immediate parent has display:contents and no bounds.
function chatColumn(anchor: Element) {
  return anchor.closest('[data-chat-column]') ?? anchor.parentElement
}

// Native tabs and window actions are composited above the page, even above a fixed menu.
export function composerHeader(element: Element) {
  const bar = element.closest('.input-bar')
  return bar && chatColumn(bar)?.querySelector(':scope > .chat-header')
}

export function useChatPopup(open: boolean, popup: RefObject<HTMLElement | null>, edge: 'header' | 'composer') {
  useLayoutEffect(() => {
    const element = popup.current
    if (!open || !element) return
    const anchor = element.closest(edge === 'header' ? '.chat-header' : '.input-bar')
    if (!anchor) return
    const column = chatColumn(anchor)
    if (!column) return

    const header = edge === 'composer' ? composerHeader(anchor) : null
    const input = edge === 'composer' ? anchor.querySelector('.input-wrapper') : null
    const place = () => {
      const bounds = column.getBoundingClientRect()
      const bar = anchor.getBoundingClientRect()
      // Notices above the input may be covered, the field and its caret may not.
      const top = input?.getBoundingClientRect().top ?? bar.top
      if (input) element.style.bottom = (bar.bottom - top) + 'px'
      const room = edge === 'header'
        ? Math.min(window.innerHeight, bounds.bottom) - bar.bottom
        : top - Math.max(0, bounds.top, header?.getBoundingClientRect().bottom ?? 0)
      element.style.setProperty('--chat-popup-room', Math.max(0, Math.floor(room)) + 'px')
    }
    place()
    // A multiline prompt or a wrapping header can grow without a window resize.
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null
    observer?.observe(anchor)
    observer?.observe(column)
    if (header) observer?.observe(header)
    if (input) observer?.observe(input)
    window.addEventListener('resize', place)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [open, popup, edge])
}
