import { effect, signal } from '@preact/signals'
import { activeWidgets, cardTab } from './widgets'

/** One tab's waits on its question and permission cards while this page is
 *  open. The transcript records them too, but only once the call has ended:
 *  until then the page's own times keep them out of the worked time. */
export interface CardWaits {
  /** When the earliest card still open was asked. */
  since?: number
  spans: ReadonlyArray<readonly [number, number]>
}

/** Enough for the turns on screen; older turns have the recorded waits. */
const MAX_SPANS = 200

export const cardWaits = signal<ReadonlyMap<string, CardWaits>>(new Map())

effect(() => {
  const open = new Map<string, number>()
  for (const card of activeWidgets.value) {
    const tab = cardTab(card)
    if (!tab || card.resolved || card.closed || card.since === undefined) continue
    open.set(tab, Math.min(open.get(tab) ?? Infinity, card.since))
  }
  const held = cardWaits.peek()
  const next = new Map(held)
  let changed = false
  for (const tab of new Set([...held.keys(), ...open.keys()])) {
    const before = held.get(tab)
    const since = open.get(tab)
    if (before?.since === since) continue
    // The earliest card was answered: its time is over, whatever stays open.
    const over = before?.since !== undefined && (since === undefined || since > before.since)
    const spans = over ? [...before.spans, [before.since!, Date.now()] as const].slice(-MAX_SPANS) : before?.spans ?? []
    next.set(tab, { ...(since === undefined ? {} : { since }), spans })
    changed = true
  }
  if (changed) cardWaits.value = next
})

export function forgetCardWaits(tabId: string): void {
  if (!cardWaits.peek().has(tabId)) return
  const next = new Map(cardWaits.peek())
  next.delete(tabId)
  cardWaits.value = next
}
