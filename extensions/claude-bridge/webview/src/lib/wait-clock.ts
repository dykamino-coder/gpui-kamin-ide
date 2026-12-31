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


/** A short refresh keeps its original icon and never starts an animation.
 *  `busy` may name what is waited for: another name is another wait. */
export function useLongWait(busy: boolean | string, after = QUIET_MS): boolean {
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    setLong(false)
    if (!busy) return
    const timer = setTimeout(() => setLong(true), after)
    return () => clearTimeout(timer)
  }, [busy, after])
  return !!busy && long
}
