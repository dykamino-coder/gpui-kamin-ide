// One wait can pass through several components: the start of the page, then the
// history of its chat. The person waits once, so they share one beginning.
import { useLayoutEffect, useState } from 'preact/hooks'

/** A wait that is over sooner is not announced: it would only flash. */
export const QUIET_MS = 400

let waiting = 0
let began: number | undefined

/** The panel of this page has waited so long before the page began. */
const waited = (): number => (window as { __kaminWaited?: number }).__kaminWaited ?? 0

/** When the wait began that the caller is a part of. `since`: the time a new one
 *  counts from; 0, the start of the page, goes on with the wait of its panel. */
export function useWait(since?: number): number {
  const [from] = useState(() => began ??= since === 0 ? -waited() : since ?? performance.now())
  useLayoutEffect(() => {
    waiting++
    return () => {
      waiting--
      // The next one may take over in the same change of the page.
      queueMicrotask(() => { if (!waiting) began = undefined })
    }
  }, [])
  return from
}


/** A short refresh keeps its original icon and never starts an animation. */
export function useLongWait(busy: boolean): boolean {
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    if (!busy) { setLong(false); return }
    const timer = setTimeout(() => setLong(true), QUIET_MS)
    return () => clearTimeout(timer)
  }, [busy])
  return busy && long
}
