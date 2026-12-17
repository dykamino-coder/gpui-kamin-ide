// The conversation-segment transition each tab is in, as a signal the strip
// renders. The lifecycle (one record per tab, its timeout, which page settles
// it) is the library's RangeTransitions; this file only publishes it.
import { RangeTransitions, type RangeTransition } from '@kamin/bridge-client/session/range-transitions'
import type { HistoryRange } from '@kamin/bridge-contracts/history-range'
import { signal } from '@preact/signals'
import type { DisplaySegment } from './compact-segments'

export type SegmentTarget = { kind: 'segment'; seg: DisplaySegment; total: number } | { kind: 'current' }

export type SegmentNav = RangeTransition<SegmentTarget>

export const segmentNavByTab = signal<ReadonlyMap<string, SegmentNav>>(new Map())

const transitions = new RangeTransitions<SegmentTarget>(
  (all) => (segmentNavByTab.value = all),
  (target) => (target.kind === 'segment' ? target.seg : undefined),
)

/** Start a transition; `onExpire` runs if it is still the tab's transition after `ms`. */
export function beginSegmentNav(tabId: string, target: SegmentTarget, ms: number, onExpire: (nav: SegmentNav) => void, previous?: HistoryRange): SegmentNav {
  return transitions.begin(tabId, target, ms, onExpire, previous)
}

/** The transition failed: keep the target so it can be retried. */
export function failSegmentNav(tabId: string, target: SegmentTarget, reason: string): void {
  transitions.fail(tabId, target, reason)
}

/** The transition reached its target. With `fromTs`, only a pending load of that
 *  segment is settled (a late page of another transition is not its answer). */
export function settleSegmentNav(tabId: string, fromTs?: string, toTs?: string): boolean {
  return transitions.settle(tabId, fromTs, toTs)
}