import { useLayoutEffect, useRef, useState } from 'preact/hooks'

const FIRST_ROWS = 8
const MOST_ROWS = 64
/** Script time one frame spends on new rows; the browser lays them out in the rest of it. */
const FRAME_BUDGET_MS = 8

/** How many rows the next frame draws, from what the last ones cost. */
export function nextPortion(rows: number, spentMs: number): number {
  const fits = Math.floor((rows * FRAME_BUDGET_MS) / Math.max(spentMs, 0.1))
  return Math.max(1, Math.min(fits, rows * 2, MOST_ROWS))
}

/** The number of `total` rows to draw now. It grows frame by frame up to `total`. */
export function useDrawnRows(total: number): number {
  const [drawn, setDrawn] = useState(FIRST_ROWS)
  const portion = useRef(FIRST_ROWS)
  const started = useRef(performance.now())
  useLayoutEffect(() => {
    if (drawn >= total) return
    portion.current = nextPortion(portion.current, performance.now() - started.current)
    const frame = requestAnimationFrame(() => {
      started.current = performance.now()
      setDrawn(drawn + portion.current)
    })
    return () => cancelAnimationFrame(frame)
  }, [drawn, total])
  return drawn
}
