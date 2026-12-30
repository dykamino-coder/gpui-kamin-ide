import { useLayoutEffect } from 'preact/hooks'
import { edgeStrip, watchObstacles } from './feed-strip'

declare global {
  interface Window { __kaminCanFade?: boolean }
}

export type EdgeScroll = (top: number, gap: number, pinned: boolean) => void
type Listener = { current: EdgeScroll | null }

// The strip lives inside the same clipping rectangle as the feed, separate
// from its scrolling contents. It cannot outlive or move ahead of the frame.
export function watchFeedEdges(
  panel: HTMLElement, content: HTMLElement, listener: Listener,
): () => void {
  const area = panel.parentElement!
  const contrast = matchMedia('(forced-colors: active), (prefers-contrast: more)')
  const above = edgeStrip(area, 'top')
  const below = edgeStrip(area, 'bottom')
  let depth = 0
  let scale = 1
  let previousTop = 0
  let pinned = panel.style.overflowAnchor === 'none'
  let atEnd = false
  const extent = (distance: number) => Math.max(0, Math.min(depth, Math.round(distance * scale)))

  function scroll(top: number, gap: number, following: boolean): void {
    // Easing a new line into view while pinned is not a scroll away from it.
    atEnd = gap <= 1 || (following && atEnd && top >= previousTop)
    previousTop = top
    pinned = following
    above.show(extent(top))
    below.show(atEnd ? 0 : extent(gap))
  }
  function measure(): void {
    const rect = panel.getBoundingClientRect()
    scale = window.devicePixelRatio
    const height = Math.round(innerHeight * scale)
    const room = rect.height > 420 && rect.left === 0 && area.getBoundingClientRect().left === 0
    const range = panel.scrollHeight - panel.clientHeight
    depth = !room || range <= 1 || contrast.matches ? 0 : Math.min(32, Math.ceil(height * .035))
    const inset = depth ? Math.ceil(depth / scale) + 3 + 'px' : ''
    if (panel.style.scrollPaddingBlock !== inset) {
      panel.style.scrollPaddingBlock = inset
      area.style.setProperty('--feed-inset', inset)
    }
    overlays.measure()
    above.place(rect, depth, scale)
    below.place(rect, depth, scale)
    scroll(panel.scrollTop, range - panel.scrollTop, pinned)
  }
  function reveal(e: FocusEvent): void {
    const target = e.target
    if (depth && target instanceof HTMLElement && target !== panel && target.matches(':focus-visible'))
      target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }

  listener.current = scroll
  const events = new AbortController()
  const options = { signal: events.signal }
  panel.addEventListener('focusin', reveal, options)
  contrast.addEventListener('change', measure, options)
  window.addEventListener('resize', measure, options)
  const bounds = new ResizeObserver(measure)
  bounds.observe(panel)
  bounds.observe(content)
  const overlays = watchObstacles((boxes) => {
    above.protect(boxes)
    below.protect(boxes)
  })
  measure()
  return () => {
    events.abort()
    overlays.stop()
    bounds.disconnect()
    listener.current = null
    panel.style.scrollPaddingBlock = ''
    area.style.removeProperty('--feed-inset')
    above.remove()
    below.remove()
  }
}

export function useFeedEdges(
  ref: { current: HTMLElement | null }, listener: Listener, tab: string | null, empty: boolean,
): void {
  useLayoutEffect(() => {
    const content = ref.current
    const panel = content?.closest<HTMLElement>('.chat-panel')
    if (window.__kaminCanFade && tab && !empty && panel?.parentElement && content)
      return watchFeedEdges(panel, content, listener)
  }, [tab, empty])
}
