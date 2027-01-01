// The program shows many chats at once and opens them together. A page tells it
// once that its chat is there: nothing on it is loading any more.
import { useEffect, useLayoutEffect } from 'preact/hooks'

let waiting = 0
let told = false

const tell = (): void => (window as { __kaminStands?: () => void }).__kaminStands?.()

/** Keeps the page "loading" while the caller is mounted. */
export function useLoading(): void {
  // Before the first paint: a cue that goes at once counts too.
  useLayoutEffect(() => {
    waiting++
    return () => {
      waiting--
      // One cue may give way to the next one in the same change of the page.
      queueMicrotask(() => {
        if (told || waiting > 0) return
        told = true
        tell()
      })
    }
  }, [])
}
/** A console is taken apart while nobody sees it, so each time it comes back it
 *  stands anew: once `there`, in the second frame, which follows the one with it. */
export function useStandsAgain(there: boolean): void {
  useEffect(() => {
    if (!there) return
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(tell) })
    return () => cancelAnimationFrame(frame)
  }, [there])
}
