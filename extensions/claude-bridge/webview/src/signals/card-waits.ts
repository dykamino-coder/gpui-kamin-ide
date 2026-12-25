import { effect, signal } from '@preact/signals'
import type { CardWaits } from '@kamin/bridge-client/chat-view'
import { activeWidgets, cardTab } from './widgets'

/** Enough for the turns on screen; older turns have the recorded waits. */
const MAX_SPANS = 200

/** By tab. The transcript records the waits too, but only once the call has ended. */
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
