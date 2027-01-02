// A chat at its end stood on what was under it: a card that closed, a finished
// compaction, a taller input took their height away, and every line the reader
// was on moved down. Their room stays at the end of the chat instead, and what
// is written next takes it before the chat moves.

import { ROW_KEY_ATTR } from './scroll-anchor'

/** The last rows on the screen; one that is gone leaves the next to go by. */
const MARKS = 3
/** The status line leaves with its turn: it is no row to go by. */
const ROWS = `[${ROW_KEY_ATTR}]:not([data-live-turn])`

/** The room is the element after the list. */
export function createFeedRest(host: HTMLElement, list: HTMLElement, moved: (top: number) => void) {
  const space = list.nextElementSibling as HTMLElement | null
  if (!space) return null
  // A window the person made taller shows more of the chat, not room.
  const frame = host.closest('[data-chat-column]') ?? host
  const inset = parseFloat(getComputedStyle(host).paddingBottom) || 0
  const edge = parseFloat(getComputedStyle(list).paddingBottom) || 0
  let room = 0
  let marks: { key: string; top: number }[] = []
  let size = ''
  let tall = 0
  let free = 0

  function keep(next: number): void {
    if (next === room) return
    room = next
    space!.style.height = room ? `${room}px` : ''
  }

  /** What a chat shorter than the screen leaves empty under its last row: the list is
   *  as tall as the screen then. Rows that come above take it, not the room. */
  function unfilled(): number {
    const last = list.lastElementChild
    const left = last ? list.getBoundingClientRect().bottom - edge - last.getBoundingClientRect().bottom : 0
    return left < 1 ? 0 : left
  }

  function stay(down: number): void {
    if (down < 1) return
    host.scrollTop += down
    moved(host.scrollTop)
  }

  /** `follows`: the chat is held at its end here, not by the browser.
   *  `scrolled`: the reader may have moved the rows. What he cannot do is to move
   *  them down and be at the end: that is the browser, when the end came closer. */
  function settle(follows: boolean, scrolled = false): void {
    const now = `${frame.clientWidth}:${frame.clientHeight}`
    if (now !== size) {
      size = now
      marks = []
      return keep(0)
    }
    if (!marks.length) return
    // By name: the rows are mounted anew when the chat lets its oldest ones go.
    const rows = new Map(Array.from(list.querySelectorAll(ROWS), row => [row.getAttribute(ROW_KEY_ATTR), row]))
    const mark = marks.find(({ key }) => rows.has(key))
    if (!mark) return keep(0)
    const view = host.getBoundingClientRect()
    const down = rows.get(mark.key)!.getBoundingClientRect().top - view.top - mark.top
    const under = space!.getBoundingClientRect().bottom + inset - view.bottom
    // Rows that took another height above the screen push its rows and the end alike.
    // A part of a pixel is the rounding of the scroll: taken from the room in
    // every frame, it let the rows slide.
    const end = under + Math.max(0, free - unfilled()) - down
    const grown = Math.abs(end) < 1 ? 0 : end
    if (scrolled && (under >= 1 || down < 1)) return
    keep(Math.max(0, room - grown))
    if (follows || grown < 0) stay(down)
  }

  /** What the reader sees now. */
  function mark(): void {
    marks = []
    tall = host.scrollHeight
    const { top, bottom } = host.getBoundingClientRect()
    free = unfilled()
    const rows = list.querySelectorAll(ROWS)
    for (let i = rows.length - 1; i >= 0 && marks.length < MARKS; i--) {
      const box = rows[i]!.getBoundingClientRect()
      if (box.bottom <= top) break
      if (box.top < bottom && box.height) marks.push({ key: rows[i]!.getAttribute(ROW_KEY_ATTR)!, top: box.top - top })
    }
  }

  /** A scroll of a chat that is as tall as it was: no layout moved it, but the
   *  reader, a search in the page or a jump to a row. */
  const sameChat = (): boolean => host.scrollHeight === tall

  /** Another chat is put at its place. While the rows of the last one still stand
   *  for it, they stand where they were. */
  function open(): void {
    if (!list.inert) keep(0)
  }

  return { settle, mark, open, sameChat }
}