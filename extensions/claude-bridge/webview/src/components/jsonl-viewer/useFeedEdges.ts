import { useLayoutEffect } from 'preact/hooks'
import { behindTabs } from '../../signals/jsonl-window'

interface FeedEdges {
  height: number
  top: number
  bottom: number
  above: boolean
  below: boolean
}

declare global {
  interface Window { __kaminFeedEdges?: (edges: FeedEdges) => void }
}

export type EdgeScroll = (top: number, gap: number) => void
type Listener = { current: EdgeScroll | null }
const clear = { height: 0, top: 0, bottom: 0, above: false, below: false }
const overlays = '[role=menu], [role=dialog], [role=tooltip], [role=search], [role=searchbox], #__kamin-transport-banner'
const control = 'button, a, input, textarea, summary, [tabindex], [role=button]'

/** Only the Windows compositor can fade the page after recovering the ink.
 * Reuse the scroll pin's measurements. A scroll inside the feed reads no
 * layout here and sends nothing until an end of the conversation is crossed. */
export function watchFeedEdges(
  panel: HTMLElement, content: HTMLElement, listener: Listener, send: (state: FeedEdges) => void,
): () => void {
  const contrast = matchMedia('(forced-colors: active), (prefers-contrast: more)')
  let last = clear
  let geometry = clear
  let blocked = false
  let finding = false
  let hovering = false
  function scroll(top: number, gap: number): void {
    const enabled = !blocked && geometry.height > 0
    const above = enabled && top > 1
    const below = enabled && gap > 1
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
    const px = (n: number): number => Math.round(n * window.devicePixelRatio)
    geometry = rect.height <= 420 ? clear : {
      height: px(innerHeight), top: px(rect.top), bottom: px(rect.bottom), above: false, below: false,
    }
    refresh()
  }
  function protect(): void {
    blocked = contrast.matches || finding || hovering || panel.contains(document.activeElement) ||
      document.getSelection()?.isCollapsed === false || !!document.querySelector(overlays)
    refresh()
  }
  function keyboard(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') finding = true
    else if (e.key === 'Escape') finding = false
    else return
    protect()
  }
  function pointer(e: PointerEvent): void {
    const node = e.type === 'pointerout' ? e.relatedTarget : e.target
    const next = node instanceof Element && panel.contains(node) && !!node.closest(control)
    if (next === hovering) return
    hovering = next
    protect()
  }
  listener.current = scroll
  const events = new AbortController()
  const options = { signal: events.signal }
  document.addEventListener('selectionchange', protect, options)
  document.addEventListener('focusin', protect, options)
  document.addEventListener('focusout', protect, options)
  document.addEventListener('keydown', keyboard, { ...options, capture: true })
  panel.addEventListener('pointerover', pointer, options)
  panel.addEventListener('pointerout', pointer, options)
  contrast.addEventListener('change', protect, options)
  window.addEventListener('resize', measure, options)
  const bounds = new ResizeObserver(measure)
  bounds.observe(panel)
  bounds.observe(content)
  const portals = new MutationObserver(changes => {
    // Skip the rows mounted while scrolling. Menus and tooltips live outside them.
    for (const change of changes) {
      if (content.contains(change.target)) continue
      for (const node of [...change.addedNodes, ...change.removedNodes]) {
        if (node instanceof Element && (node.matches(overlays) || node.querySelector(overlays))) return protect()
      }
    }
  })
  portals.observe(document.body, { childList: true, subtree: true })
  protect()
  measure()
  return () => {
    events.abort()
    portals.disconnect()
    bounds.disconnect()
    listener.current = null
    if (last.height) send(clear)
  }
}

export function useFeedEdges(
  ref: { current: HTMLElement | null }, listener: Listener, tab: string | null, paused: boolean,
): void {
  const send = window.__kaminFeedEdges
  const suspended = paused || !tab || (!!send && behindTabs.value.has(tab))
  useLayoutEffect(() => {
    const content = ref.current
    const panel = content?.closest<HTMLElement>('.chat-panel')
    if (send && !suspended && panel && content) return watchFeedEdges(panel, content, listener, send)
  }, [tab, suspended, send])
}
