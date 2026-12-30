import { useLayoutEffect } from 'preact/hooks'

interface FeedEdges {
  height: number
  top: number
  bottom: number
  above: number
  below: number
}

declare global {
  interface Window { __kaminFeedEdges?: (edges: FeedEdges) => void }
}

export type EdgeScroll = (top: number, gap: number) => void
type Listener = { current: EdgeScroll | null }
const clear = { height: 0, top: 0, bottom: 0, above: 0, below: 0 }

/** Only the Windows compositor can fade the page after recovering the ink.
 * Reuse the scroll pin's measurements. A scroll inside the feed reads no
 * layout here and sends nothing outside the two narrow end zones. */
export function watchFeedEdges(
  panel: HTMLElement, content: HTMLElement, listener: Listener, send: (state: FeedEdges) => void,
): () => void {
  const contrast = matchMedia('(forced-colors: active), (prefers-contrast: more)')
  let last = clear
  let geometry = clear
  let band = 0
  let scale = 1
  let previousTop = 0
  function extent(distance: number): number {
    return Math.max(0, Math.min(band, Math.round(distance * scale)))
  }
  function scroll(top: number, gap: number): void {
    const above = extent(top)
    // ownScroll disables browser anchoring while following the tail. A resize
    // can precede the pin's write, or that write can take several frames. The
    // temporary gap is not a scroll away from the end. A reader moving up
    // releases this guard even within the pin threshold.
    const following = last.height > 0 && !last.below && top >= previousTop &&
      panel.style.overflowAnchor === 'none'
    previousTop = top
    // Chromium rounds both heights to CSS pixels, but scrollTop is fractional.
    // Use the pin's one-pixel landing tolerance, including after a row shrinks.
    const below = following || gap <= 1 ? 0 : extent(gap)
    const next = above || below ? geometry : clear
    if (last.above === above && last.below === below && last.height === next.height &&
      last.top === next.top && last.bottom === next.bottom) return
    last = { ...next, above, below }
    send(last)
  }
  function refresh(): void {
    const top = panel.scrollTop
    scroll(top, panel.scrollHeight - top - panel.clientHeight)
  }
  function measure(): void {
    const rect = panel.getBoundingClientRect()
    scale = window.devicePixelRatio
    const px = (n: number): number => Math.round(n * scale)
    const height = px(innerHeight)
    band = contrast.matches || rect.height <= 420 ? 0 : Math.min(32, Math.ceil(height * .035))
    geometry = { height, top: px(rect.top), bottom: px(rect.bottom), above: 0, below: 0 }
    // Scroll padding affects reveal operations (keyboard and find), never layout.
    const inset = band ? String(Math.ceil(band / scale) + 3) + 'px' : ''
    panel.style.scrollPaddingBlock = inset
    panel.style.setProperty('--feed-inset', inset)
    refresh()
  }
  function reveal(e: FocusEvent): void {
    const target = e.target
    if (band && target instanceof HTMLElement && target !== panel && target.matches(':focus-visible'))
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
  measure()
  return () => {
    events.abort()
    panel.style.scrollPaddingBlock = ''
    panel.style.removeProperty('--feed-inset')
    bounds.disconnect()
    listener.current = null
    if (last.height) send(clear)
  }
}

export function useFeedEdges(
  ref: { current: HTMLElement | null }, listener: Listener, tab: string | null, empty: boolean,
): void {
  const send = window.__kaminFeedEdges
  const suspended = empty || !tab
  useLayoutEffect(() => {
    const content = ref.current
    const panel = content?.closest<HTMLElement>('.chat-panel')
    if (send && !suspended && panel && content) return watchFeedEdges(panel, content, listener, send)
  }, [tab, suspended, send])
}
