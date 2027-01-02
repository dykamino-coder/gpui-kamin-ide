import { useEffect, useRef, useState } from 'preact/hooks'
import { chatOpened } from '../../lib/chat-perf'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { restoredPlaces } from '../../signals/restored-places'
import { tabScrollMemory } from '../../signals/scroll-memory'
import { INITIAL_RENDER_CAP } from './render-window'
import { anchorWindowCap } from './scroll-anchor'

const RENDER_CAP_STEP = 96

/** How many rows are drawn, and what a render tells the loaders about them.
 *  Mounting thousands of rows in one pass froze the page for seconds, so the
 *  number grows in steps while the reader scrolls up. */
export interface RowWindow {
  readonly cap: number
  readonly setCap: (cap: number) => void
  /** Rows a tall screen was filled with: the window does not shrink below them. */
  readonly floor: { current: number }
  /** The range the last render showed. A burst of new rows above a reader extends
   *  it without a request, and the next scroll must grow that range. */
  readonly projected: { current: number }
  /** Older rows that are held and not drawn. */
  readonly hidden: { current: number }
  readonly drawn: { current: number }
  /** Rows are here and wait behind the cover for the ones above them (filled-opening.ts). */
  readonly waiting: { current: boolean }
  /** Set until the enlarged window is on the screen: a burst of scroll events grows it once. */
  readonly growing: { current: boolean }
  /** `fill`: the rows do not reach the end of the screen yet. */
  growHeld(fill: boolean): void
  /** Room for a page of `rows` that was put above the held ones. */
  growFor(rows: number): void
}

export function useRowWindow(): RowWindow {
  const [cap, setCap] = useState(INITIAL_RENDER_CAP)
  const kept = useRef<Omit<RowWindow, 'cap'> | null>(null)
  kept.current ??= (() => {
    const floor = { current: INITIAL_RENDER_CAP }
    const projected = { current: INITIAL_RENDER_CAP }
    const drawn = { current: 0 }
    const growing = { current: false }
    const grow = (rows: number) => setCap((now) => Math.max(now, projected.current) + rows)
    return {
      setCap, floor, projected, hidden: { current: 0 }, drawn, waiting: { current: false }, growing,
      growHeld(fill) {
        growing.current = true
        if (fill) floor.current = Math.max(floor.current, drawn.current + RENDER_CAP_STEP)
        grow(RENDER_CAP_STEP)
      },
      growFor: (rows) => grow(Math.min(RENDER_CAP_STEP, rows)),
    }
  })()
  return { cap, ...kept.current }
}

/** A chat opens with a short window, or with one that reaches the row it was left at.
 *  `hasRows`: after a reload the rows come later than the tab and the place. */
export function useWindowOfTab({ floor, growing, setCap }: RowWindow, tab: string | null, hasRows: boolean): void {
  const revision = tab && restoredPlaces.value.get(tab)
  useEffect(() => {
    if (!tab) return
    chatOpened()
    floor.current = INITIAL_RENDER_CAP
    const saved = tabScrollMemory.get(tab)
    setCap(
      saved && !saved.atBottom && saved.anchor
        ? anchorWindowCap(jsonlEntriesByTab.peek().get(tab) ?? [], saved.anchor.key, INITIAL_RENDER_CAP)
        : INITIAL_RENDER_CAP,
    )
    growing.current = false
  }, [tab, hasRows, revision])
}
