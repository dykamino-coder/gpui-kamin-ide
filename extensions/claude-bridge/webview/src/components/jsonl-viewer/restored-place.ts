import { useLayoutEffect, useRef } from 'preact/hooks'
import { giveUpPlace, placeOnTheWay, restoredPlaces } from '../../signals/restored-places'
import { tabScrollMemory, type TabScroll } from '../../signals/scroll-memory'
import { layOutEnd, restoreAnchor } from './scroll-anchor'

// Distance (px) from the bottom still counted as "at bottom".
export const AT_BOTTOM_PX = 80
/** Frames in which no row took another height: the chat is open. */
const CALM_FRAMES = 3
/** What moves the view or is about to: the reader's own way ends the hold of the old place. */
const INPUT = ['wheel', 'pointerdown', 'touchmove', 'keydown']

export interface OpeningHold {
  place(): void
  /** The reader took the view: what he does from now on is his place. */
  end(): void
}

/** Puts an opened chat where its reader left it, or at its end, before the first
 *  frame that shows its rows, and again whenever the rows take other heights in
 *  the frames that follow: a row has a guessed height until the frame that draws
 *  it. Returns that hold while it goes on, for the observer of the list, which
 *  runs after the layout of a frame and before its paint. It goes on until the
 *  heights stay, however long the frames take: a height that changes later is
 *  taken for a new line and is eased. A reader's row is held the same way: the
 *  browser holds what is first on the screen, and with an edge of the answer above
 *  it there, that answer pushed the row down as it took its height. */
export function useRestoredPlace(tab: string | undefined, hasEntries: boolean, chat: {
  host(): HTMLElement | null
  container: { current: HTMLElement | null }
  pin(on: boolean): void
  pinned(): boolean
  /** Goes to the end in this frame. */
  toEnd(): void
  placed(top: number): void
  settled(): void
}): { current: OpeningHold | null } {
  const restoring = useRef<OpeningHold | null>(null)
  const revision = tab && restoredPlaces.value.get(tab)
  useLayoutEffect(() => {
    if (!tab) return
    const saved = tabScrollMemory.get(tab)
    const left = saved && !saved.atBottom ? saved : null
    // An empty chat would take a reader who had scrolled up to its end.
    if (left && !hasEntries) return
    let frame = 0
    let calm = 0
    let last = -1
    let asked = false
    const place = () => {
      const el = chat.host()
      if (!el) return
      asked ||= placeOnTheWay(tab)
      if (left) returnTo(left, el, chat.container.current, asked)
      else {
        if (chat.container.current) layOutEnd(chat.container.current, el.clientHeight)
        chat.toEnd()
      }
      chat.placed(el.scrollTop)
      // Rows that come below the reader's one change nothing for him.
      const now = left ? el.scrollTop : el.scrollHeight
      if (now !== last || placeOnTheWay(tab)) calm = 0
      last = now
    }
    const release = () => {
      if (frame) cancelAnimationFrame(frame)
      for (const name of INPUT) chat.host()?.removeEventListener(name, end)
      restoring.current = null
    }
    const end = () => {
      release()
      giveUpPlace(tab)
      const el = chat.host()
      if (left && el) chat.pin(el.scrollHeight - el.scrollTop - el.clientHeight < AT_BOTTOM_PX)
      chat.settled()
    }
    // Heard before the panel's own handlers: the scroll that follows is the reader's.
    if (left) for (const name of INPUT) chat.host()?.addEventListener(name, end, { passive: true })
    chat.pin(!left)
    restoring.current = { place, end }
    // Measuring the empty cover forces layout of the whole page during
    // startup. The first rows run this effect again before paint. A pending
    // message can already be on screen before it enters the transcript.
    if (hasEntries || chat.container.current?.querySelectorAll('[data-history-index]').length) place()
    const wait = (): void => {
      frame = requestAnimationFrame(() => {
        frame = 0
        // A reader who scrolls away ends it at once.
        if ((++calm < CALM_FRAMES || placeOnTheWay(tab)) && (left || chat.pinned())) return wait()
        end()
      })
    }
    wait()
    return release
  }, [tab, hasEntries, revision])
  return restoring
}

/** The row the reader was on, at the same offset (the viewer drew a window that
 *  contains it). Only when that row is gone does the pixel offset stand in. While
 *  the row is read from the disk (`asked`) the offset says nothing about the rows
 *  that are here: the chat stands at its end. At zero it would stand at the start
 *  of its newest rows, as a reader who asks for older ones does. */
function returnTo(saved: TabScroll, el: HTMLElement, container: HTMLElement | null, asked: boolean): void {
  if (saved.anchor && container && restoreAnchor(el, container, saved.anchor)) return
  const end = Math.max(0, el.scrollHeight - el.clientHeight)
  el.scrollTop = asked ? end : Math.min(saved.scrollTop, end)
}
