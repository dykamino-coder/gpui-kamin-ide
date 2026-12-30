// Everything under the feed is for writing and answering. The program lays its
// notes over the page and keeps them clear of that part, so it is told how high
// it is, each time it changes.
import type { RefObject } from 'preact'
import { useLayoutEffect } from 'preact/hooks'

type Host = { __kaminFoot?: (height: number) => void }

export function useFoot(feed: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const tell = (window as Host).__kaminFoot
    const area = feed.current
    if (!tell || !area || typeof ResizeObserver === 'undefined') return
    let last = -1
    const measure = () => {
      const height = Math.max(0, Math.round(window.innerHeight - area.getBoundingClientRect().bottom))
      if (height === last) return
      last = height
      tell(height)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    return () => observer.disconnect()
  }, [])
}