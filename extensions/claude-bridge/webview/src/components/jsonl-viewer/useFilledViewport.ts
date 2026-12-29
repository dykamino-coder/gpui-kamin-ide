import { useEffect } from 'preact/hooks'
import { placeOnTheWay } from '../../signals/restored-places'
import { activeTabId } from '../../signals/tabs'
import { chatAtBottom } from '../../signals/ui'
import { viewportUnfilled } from './fill-viewport'
import { NEAR_TOP_PX } from './useChatScrollPin'

/** Asks for older rows while the drawn ones do not fill the viewport: nothing can
 *  be scrolled there, so the loader of a scroll up never runs (fill-viewport.ts).
 *  Checked again after every change in `deps`, each landed page or grown window
 *  among them, and measured after layout, hence the frame. */
export function useFilledViewport(
  container: { current: HTMLElement | null },
  ready: boolean,
  onNearTop: (fill?: boolean) => void,
  deps: readonly unknown[],
): void {
  useEffect(() => {
    if (!ready) return
    const frame = requestAnimationFrame(() => {
      const host = container.current?.closest<HTMLElement>('.chat-panel')
      if (!host) return
      // Folding steps can shrink content to fit the viewport without firing a scroll event.
      // A chat that still reads the part its reader was in stands at its end as well.
      if (host.scrollHeight - host.scrollTop - host.clientHeight <= 1 && !chatAtBottom.peek() && !placeOnTheWay(activeTabId.peek() ?? ''))
        window.__scrollChatToBottom?.()
      if (viewportUnfilled(host.scrollHeight, host.clientHeight, NEAR_TOP_PX)) onNearTop(true)
      else if (!chatAtBottom.peek() && host.scrollTop < NEAR_TOP_PX) onNearTop()
    })
    return () => cancelAnimationFrame(frame)
  }, [ready, onNearTop, ...deps])
}
