// The conversation-segment transition a tab is in, and how it ended.
//
// Opening an archived segment is a one-way request answered later by a page;
// going back to Current re-asks for the live replay. Neither had an outcome the
// view could show: a refused request just reverted the mode, a lost page left
// the tab in an empty archived view, and a failed replay request was swallowed.
// One record per tab names the transition (its id, the target) and its state,
// so the strip can show the reason and offer the same transition again.
import { matchesRange, type HistoryRange } from '@kamin/bridge-contracts/history-range'
import { signal } from '@preact/signals'
import type { DisplaySegment } from './compact-segments'

export type SegmentTarget = { kind: 'segment'; seg: DisplaySegment; total: number } | { kind: 'current' }

export interface SegmentNav {
  id: number
  target: SegmentTarget
  status: 'loading' | 'failed'
  reason?: string
  previous?: HistoryRange
}

export const segmentNavByTab = signal<ReadonlyMap<string, SegmentNav>>(new Map())

let nextId = 0
const timers = new Map<string, ReturnType<typeof setTimeout>>()

function put(tabId: string, nav: SegmentNav | undefined): void {
  const next = new Map(segmentNavByTab.peek())
  if (nav) next.set(tabId, nav)
  else next.delete(tabId)
  segmentNavByTab.value = next
}

function stopTimer(tabId: string): void {
  const timer = timers.get(tabId)
  if (timer !== undefined) clearTimeout(timer)
  timers.delete(tabId)
}

/** Start a transition; `onExpire` runs if it is still the tab's transition after `ms`. */
export function beginSegmentNav(tabId: string, target: SegmentTarget, ms: number, onExpire: (nav: SegmentNav) => void, previous?: HistoryRange): SegmentNav {
  stopTimer(tabId)
  const nav: SegmentNav = { id: ++nextId, target, status: 'loading', previous }
  put(tabId, nav)
  timers.set(tabId, setTimeout(() => {
    timers.delete(tabId)
    if (segmentNavByTab.peek().get(tabId)?.id === nav.id) onExpire(nav)
  }, ms))
  return nav
}

/** The transition failed: keep the target so it can be retried. */
export function failSegmentNav(tabId: string, target: SegmentTarget, reason: string): void {
  stopTimer(tabId)
  put(tabId, { id: ++nextId, target, status: 'failed', reason })
}

/** The transition reached its target. With `fromTs`, only a pending load of that
 *  segment is settled (a late page of another transition is not its answer). */
export function settleSegmentNav(tabId: string, fromTs?: string, toTs?: string): boolean {
  const nav = segmentNavByTab.peek().get(tabId)
  if (!nav) return false
  if (fromTs !== undefined && !(nav.status === 'loading' && nav.target.kind === 'segment' && matchesRange(nav.target.seg, { fromTs, toTs }))) return false
  stopTimer(tabId)
  put(tabId, undefined)
  return true
}
