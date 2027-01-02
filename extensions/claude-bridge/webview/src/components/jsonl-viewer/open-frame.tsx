import { Component, type ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { useLoading } from '../../lib/chat-stands'
import { QUIET_MS, useWait } from '../../lib/wait-clock'
import { ChatTab } from './chat-tab'

/** Keep the already mounted rows during the quiet part of a switch. They
 * are inert, and leave as soon as there is a new screen or the wait is due.
 * No copy of the DOM or second scroll surface. */
type Frame = { hold: boolean; tab: string | null; children: ComponentChildren }
export class FeedFrame extends Component<Frame> {
  shouldComponentUpdate(next: Frame): boolean { return !next.hold }
  render({ tab, children }: Frame) { return <ChatTab.Provider value={tab}>{children}</ChatTab.Provider> }
}

/** Shares the start time with the cue that may replace the old rows. */
export function QuietWait() {
  useLoading()
  useWait()
  return null
}

export function useOldFrame(tab: string | null, hasRows: boolean, loading: boolean): boolean {
  const previous = useRef<string | null>(null)
  const selected = useRef(tab)
  const [expired, expire] = useState(false)
  const change = tab !== selected.current
  const keep = !!tab && !!previous.current && previous.current !== tab && !hasRows &&
    (change || (loading && !expired))
  useLayoutEffect(() => {
    selected.current = tab
    if (!keep) previous.current = hasRows ? tab : null
    if (change) expire(false)
  })
  useLayoutEffect(() => {
    if (!keep) return
    const timer = setTimeout(() => expire(true), QUIET_MS)
    return () => clearTimeout(timer)
  }, [keep])
  return keep
}
