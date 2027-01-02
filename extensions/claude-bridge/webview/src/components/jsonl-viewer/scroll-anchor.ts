// Where the reader is in a chat, as a row and an offset inside it.
//
// A pixel scrollTop names a place only in the window it was taken in. On
// return to a tab the drawn window is rebuilt (its cap, the rows let go at the
// top, a prepended page), so the same pixel lands on another row or at the end.
// The top visible row and how far it sits above or below the viewport top
// survive that: restore draws a window that contains the row, then puts the row
// back at the same offset.

export interface ScrollPlace {
  key: string
  /** Row top minus viewport top, in px (negative when the row starts above it). */
  offset: number
}

export interface ScrollAnchor extends ScrollPlace {
  /** The next rows. A folded turn is named by its first step: an older page that
   *  brings an earlier one renames it, and these still tell where the reader was. */
  below?: ScrollPlace[]
  /** Where the row is in the transcript, and where one a screen below it is: a
   *  chat that opens without them reads this part of its history (reach-place.ts). */
  span?: [from: number, before: number]
}

/** Only anchor is persisted. The other fields describe this DOM projection. */
export interface ScrollSample {
  anchor: ScrollAnchor
  row: RowEl
  index: number | null
  historyEnd: string | null
}

/** Answers with the place to hold and to remember, when it is not the row of the sample. */
export type ScrollReader = (sample: ScrollSample | null, pinned: boolean) => ScrollAnchor | void

const BELOW = 3

/** Attribute that carries a drawn row's key. */
export const ROW_KEY_ATTR = 'data-row-key'
/** Marks a row that is laid out even while it is out of view (useNearRows). */
export const NEAR_ATTR = 'data-near'

type Keyed = { uuid?: string | null; message?: { id?: string | null } | null; _ord?: number }

/** The stable key of a stored or drawn row. */
export function rowKey(entry: unknown): string | null {
  const e = entry as Keyed
  return e.uuid ?? e.message?.id ?? (typeof e._ord === 'number' ? `ord:${e._ord}` : null)
}

type Box = { top: number; bottom: number }
export type RowEl = {
  getAttribute(name: string): string | null
  setAttribute?(name: string, value: string): void
  getBoundingClientRect(): Box
}
type Host = { getBoundingClientRect(): Box }
type Rows = { querySelectorAll(selector: string): ArrayLike<RowEl> }

/** The store does not hold a row of ArchivePages. Its page says where it is, up to the end of the
 *  page after it. */
function pageSpan(row: RowEl): ScrollAnchor['span'] {
  const page = (row as Partial<Element>).closest?.('[data-from]')
  if (!page) return undefined
  const end = page.nextElementSibling ?? page
  return [Number(page.getAttribute('data-from')), Number(end.getAttribute('data-cursor'))]
}

/** The first drawn row that reaches below the viewport top. Rows are in
 *  document order, so their positions are monotonic: a binary search reads
 *  O(log n) boxes per scroll event, not every row. */
export function captureAnchor(host: Host, container: Rows): ScrollSample | null {
  const rows = container.querySelectorAll(`[${ROW_KEY_ATTR}]`)
  if (rows.length === 0) return null
  const top = host.getBoundingClientRect().top
  let lo = 0
  let hi = rows.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid]!.getBoundingClientRect().bottom > top) {
      found = mid
      hi = mid - 1
    } else lo = mid + 1
  }
  if (found < 0) return null
  const row = rows[found]!
  const places: ScrollPlace[] = []
  for (let i = found; i < rows.length && i <= found + BELOW; i++) {
    const key = rows[i]!.getAttribute(ROW_KEY_ATTR)
    if (key != null) places.push({ key, offset: rows[i]!.getBoundingClientRect().top - top })
  }
  const [first, ...below] = places
  if (!first || row.getAttribute(ROW_KEY_ATTR) !== first.key) return null
  const index = row.getAttribute('data-history-index')
  const span = pageSpan(row)
  return {
    anchor: { ...first, below, ...(span && { span }) },
    row,
    index: index === null ? null : Number(index),
    historyEnd: row.getAttribute('data-history-end'),
  }
}

/** The anchored row, or the nearest one below it that is still drawn, with the
 *  offset it had; it is `rows[at]` of the drawn ones. */
export function drawnPlace(container: Rows, anchor: ScrollAnchor): { row: RowEl; offset: number; rows: RowEl[]; at: number } | null {
  const rows = Array.from(container.querySelectorAll(`[${ROW_KEY_ATTR}]`))
  const drawn = new Map(rows.map((row, i) => [row.getAttribute(ROW_KEY_ATTR), i]))
  for (const { key, offset } of [anchor, ...(anchor.below ?? [])]) {
    const at = drawn.get(key)
    if (at !== undefined) return { row: rows[at]!, offset, rows, at }
  }
  return null
}

/** The place of a reader who has a break in the history at the top of the screen and
 *  came to it from below: what he reads is the row under the break. The records that
 *  come go between the two, above him. */
export function underBreak({ below, span }: ScrollAnchor): ScrollAnchor | undefined {
  const [next, ...rest] = below ?? []
  return next && { ...next, below: rest, ...(span && { span }) }
}

/** Gives the rows of a screen with `rows[at]` at `offset` their real heights in
 *  this frame. A row not laid out yet has a guessed height: the reader's line deep
 *  inside a tall one lay past its end, the row itself landed above the screen, and
 *  the browser then held the wrong row while this one took its height. The rows
 *  above the anchored one are the screen's too when that one stands below the top:
 *  one that shrank to its height took the text with it. */
function layOut(rows: RowEl[], at: number, offset: number, screen: number): void {
  const topOf = (i: number): number => rows[i]!.getBoundingClientRect().top
  for (let i = at, portion = 1; i < rows.length; portion *= 2) {
    for (const row of rows.slice(i, i + portion)) row.setAttribute?.(NEAR_ATTR, '')
    i += portion
    const last = rows[Math.min(i, rows.length) - 1]!
    if (offset + last.getBoundingClientRect().bottom - topOf(at) >= screen) break
  }
  for (let i = at - 1; i >= 0 && topOf(at) - topOf(i + 1) < offset; i--) rows[i]!.setAttribute?.(NEAR_ATTR, '')
}

/** The same for a chat that stands at its end: a row that took its height after the
 *  first frame moved every row above it. */
export function layOutEnd(container: Rows, screen: number): void {
  const rows = Array.from(container.querySelectorAll(`[${ROW_KEY_ATTR}]`))
  if (rows.length) layOut(rows, rows.length - 1, screen, screen)
}

/** Put the anchored row back at its offset. False when nothing of it is drawn.
 *  Any write, even of the same number, ends a wheel step that is under way. */
export function restoreAnchor(host: Host & { scrollTop: number }, container: Rows, anchor: ScrollAnchor): boolean {
  const place = drawnPlace(container, anchor)
  if (!place) return false
  const { top, bottom } = host.getBoundingClientRect()
  layOut(place.rows, place.at, place.offset, bottom - top)
  const off = place.row.getBoundingClientRect().top - top - place.offset
  if (Math.abs(off) >= 1) host.scrollTop += off
  return true
}

/** Where the store holds a drawn row; -1 when it does not. A drawn row may stand
 *  for stored ones: a folded turn's steps ("steps-<first>"), a tool burst
 *  ("tool-group-<first>") or one part of an answer ("<message>:part-<n>"). */
export function storedIndex(entries: ReadonlyArray<unknown>, key: string): number {
  const stored = key.replace(/^steps-/, '').replace(/^tool-group-/, '').replace(/:part-\d+$/, '')
  for (let i = entries.length - 1; i >= 0; i--) {
    if (rowKey(entries[i]) === stored || (entries[i] as Keyed).message?.id === stored) return i
  }
  return -1
}

/** Stored rows that fill a screen below the reader's one. */
const SCREEN_ROWS = 48

/** The part of the transcript that holds the row and a screen below it. */
export function anchorSpan(entries: ReadonlyArray<unknown>, key: string): [from: number, before: number] | undefined {
  const rows = entries as readonly { _pos?: number; _posEnd?: number }[]
  const at = storedIndex(entries, key)
  const from = rows[at]?._pos
  if (from === undefined) return
  for (let i = Math.min(at + SCREEN_ROWS, rows.length - 1); i > at; i--) {
    const before = rows[i]!._pos
    if (before !== undefined && before > from) return [from, before]
  }
  return [from, rows[at]!._posEnd ?? from + 1]
}

/** A render cap that draws the anchored row and a viewport's worth above it.
 *  Counted in stored rows, which is at least the drawn rows from the anchor on. */
export function anchorWindowCap(entries: ReadonlyArray<unknown>, key: string, initialCap: number): number {
  const i = storedIndex(entries, key)
  return i < 0 ? initialCap : Math.max(initialCap, entries.length - i + initialCap)
}
