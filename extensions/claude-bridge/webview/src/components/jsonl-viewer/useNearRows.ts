import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import { NEAR_ATTR } from './scroll-anchor'

/** How far from the view a row gets its real layout, on each side. */
export const NEAR_MARGIN = '200% 0px'

/** Lays a mounted row out before it comes into view. A row out of view is not
 *  laid out and has a guessed height. The browser holds the first visible row in
 *  its place, so a row that got its height only on the screen moved everything
 *  below it, the text being read too (BR-16). A height that changes above the
 *  view moves nothing: scroll anchoring takes it up. Only the rows that come
 *  near are laid out in a frame, not the whole mounted window. */
export function useNearRows(container: { current: HTMLElement | null }, rowClass: string): void {
  const watcher = useRef<IntersectionObserver | null>(null)
  const watched = useRef(new WeakSet<Element>())
  useLayoutEffect(() => {
    const host = container.current?.closest('.chat-panel')
    if (!host || typeof IntersectionObserver === 'undefined') return
    const observer = (watcher.current ??= new IntersectionObserver((events) => {
      for (const { isIntersecting, target } of events) {
        if (!isIntersecting) continue
        observer.unobserve(target)
        target.setAttribute(NEAR_ATTR, '')
      }
    }, { root: host, rootMargin: NEAR_MARGIN }))
    for (const row of container.current!.getElementsByClassName(rowClass)) {
      if (watched.current.has(row)) continue
      watched.current.add(row)
      observer.observe(row)
    }
  })
  useEffect(() => () => watcher.current?.disconnect(), [])
}
