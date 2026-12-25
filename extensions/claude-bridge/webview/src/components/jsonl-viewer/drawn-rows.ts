import { useLayoutEffect, useRef, useState } from 'preact/hooks'

const FIRST_ROWS = 8
const MOST_ROWS = 64
/** Script time one frame spends on new rows; the browser lays them out in the rest of it. */
const FRAME_BUDGET_MS = 8

const fits = (rows: number, spentMs: number) => Math.floor((rows * FRAME_BUDGET_MS) / Math.max(spentMs, 0.1))

/** How many rows the next frame draws, from what the last ones cost. */
export function nextPortion(rows: number, spentMs: number): number {
  return Math.max(1, Math.min(fits(rows, spentMs), rows * 2, MOST_ROWS))
}

/** What the last page could draw in a frame. The next page starts with it: its rows are
 *  of the same chat, and its first portion is drawn in the task that receives it. */
let firstRows = FIRST_ROWS

/** The number of `total` rows to draw now. It grows frame by frame up to `total`. */
export function useDrawnRows(total: number): number {
  const [drawn, setDrawn] = useState(firstRows)
  const measured = useRef(0)
  const portion = useRef(firstRows)
  const started = useRef(performance.now())
  useLayoutEffect(() => {
    const rows = Math.min(drawn, total) - measured.current
    if (rows > 0) {
      const spent = performance.now() - started.current
      firstRows = Math.max(1, Math.min(fits(rows, spent), FIRST_ROWS))
      portion.current = nextPortion(rows, spent)
      measured.current = drawn
    }
    if (drawn >= total) return
    const frame = requestAnimationFrame(() => {
      started.current = performance.now()
      setDrawn(drawn + portion.current)
    })
    return () => cancelAnimationFrame(frame)
  }, [drawn, total])
  return drawn
}
