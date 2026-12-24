import { useEffect, useRef } from 'preact/hooks'
import { STORE_SLACK, STORE_WINDOW, trimTabToWindow } from '../../signals/jsonl'
import { heldRows } from '../../signals/jsonl-store'
import { restTab } from '../../signals/resting-tail'
import { activeTabId } from '../../signals/tabs'
import { chatAtBottom } from '../../signals/ui'
import { captureAnchor, storedIndex } from './scroll-anchor'

/** The first stored record the screen and one more above it need. The rows
 *  below it fill the viewport, so letting go of the rest asks for no page. */
function firstCovered(tab: string, container: HTMLElement | null): number | undefined {
  const host = container?.closest<HTMLElement>('.chat-panel')
  if (!container || !host?.clientHeight) return undefined // hidden: nothing is on screen
  const { top, bottom } = host.getBoundingClientRect()
  const above = { getBoundingClientRect: () => ({ top: top - host.clientHeight, bottom }) }
  const first = captureAnchor(above, container)
  return first ? storedIndex(heldRows(tab), first.anchor.key) : -1
}

/** Lets go of the history above a reader who stays at the end of the chat for
 *  `delay` ms. New records do not put it off: a running turn never pauses. The
 *  number of records is bounded at once. The rows that go are far above the
 *  viewport, and scrolling up brings them back from disk. */
export function useRestingTail(opts: {
  tab: string | null
  atBottom: boolean
  held: number
  drawn: number
  delay: number
  container: { current: HTMLElement | null }
  busy: () => boolean
  onRest: () => void
}): void {
  const { tab, atBottom, held, drawn } = opts
  const latest = useRef(opts)
  latest.current = opts
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    if (!tab || !atBottom || timer.current !== undefined) return
    timer.current = setTimeout(() => {
      timer.current = undefined
      const { container, busy, onRest } = latest.current
      if (activeTabId.peek() !== tab || !chatAtBottom.peek() || busy()) return
      if (restTab(tab, firstCovered(tab, container.current))) onRest()
    }, opts.delay)
  }, [tab, atBottom, held, drawn])
  useEffect(() => {
    if (tab && atBottom && held > STORE_WINDOW + STORE_SLACK && trimTabToWindow(tab, STORE_WINDOW)) latest.current.onRest()
  }, [tab, atBottom, held])
  useEffect(() => () => {
    clearTimeout(timer.current)
    timer.current = undefined
  }, [tab, atBottom])
}
