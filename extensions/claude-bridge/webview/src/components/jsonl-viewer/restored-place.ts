import { useLayoutEffect, useRef } from 'preact/hooks'
import { tabScrollMemory, type TabScroll } from '../../signals/scroll-memory'
import { restoreAnchor } from './scroll-anchor'

// Distance (px) from the bottom still counted as "at bottom".
export const AT_BOTTOM_PX = 80
/** Frames in which no row took another height: the chat is open. */
const CALM_FRAMES = 3

/** Puts an opened chat where its reader left it, or at its end, before the first
 *  frame that shows its rows, and again whenever the rows take other heights in
 *  the frames that follow: a row has a guessed height until the frame that draws
 *  it. Returns that act while it goes on, for the observer of the list, which
 *  runs after the layout of a frame and before its paint. It goes on until the
 *  heights stay, however long the frames take: a height that changes later is
 *  taken for a new line and is eased. */
export function useRestoredPlace(tab: string | undefined, hasEntries: boolean, chat: {
  host(): HTMLElement | null
  container: { current: HTMLElement | null }
  pin(on: boolean): void
  pinned(): boolean
  /** Goes to the end in this frame. */
  toEnd(): void
  placed(top: number): void
  settled(): void
}): { current: (() => void) | null } {
  const restoring = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    if (!tab) return
    const saved = tabScrollMemory.get(tab)
    const left = saved && !saved.atBottom ? saved : null
    // An empty chat would take a reader who had scrolled up to its end.
    if (left && !hasEntries) return
    let frame = 0
    let calm = 0
    let height = -1
    const place = () => {
      const el = chat.host()
      if (!el) return
      // The browser itself holds a row the reader left: only the end is awaited.
      if (!left && el.scrollHeight !== height) calm = 0
      height = el.scrollHeight
      if (left) returnTo(left, el, chat.container.current)
      else chat.toEnd()
      chat.placed(el.scrollTop)
    }
    chat.pin(!left)
    restoring.current = place
    place()
    const wait = (): void => {
      frame = requestAnimationFrame(() => {
        // A reader who scrolls away ends it at once.
        if (++calm < CALM_FRAMES && (left || chat.pinned())) return wait()
        const el = chat.host()
        if (left && el) chat.pin(el.scrollHeight - el.scrollTop - el.clientHeight < AT_BOTTOM_PX)
        restoring.current = null
        chat.settled()
      })
    }
    wait()
    return () => {
      cancelAnimationFrame(frame)
      restoring.current = null
    }
  }, [tab, hasEntries])
  return restoring
}

/** The row the reader was on, at the same offset (the viewer drew a window that
 *  contains it). Only when that row is gone does the pixel offset stand in. */
function returnTo(saved: TabScroll, el: HTMLElement, container: HTMLElement | null): void {
  if (saved.anchor && container && restoreAnchor(el, container, saved.anchor)) return
  el.scrollTop = Math.max(0, Math.min(saved.scrollTop, el.scrollHeight - el.clientHeight))
}
