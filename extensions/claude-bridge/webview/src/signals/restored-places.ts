import { signal } from '@preact/signals'
import { keepLatest } from '@kamin/bridge-contracts/keep-latest'

// A layout reply can arrive after the viewer opened at the end. Wake the
// window and the scroll hold for that tab, never for ordinary scroll events.
export const restoredPlaces = signal<ReadonlyMap<string, number>>(new Map())

/** Chats whose saved row is still being read: they do not settle at another one. */
const onTheWay = new Set<string>()
export const placeOnTheWay = (tab: string): boolean => onTheWay.has(tab)
export const awaitPlace = (tab: string): unknown => onTheWay.add(tab)
export const giveUpPlace = (tab: string): unknown => onTheWay.delete(tab)

export function receivedPlaces(tabs: string[]): void {
  if (!tabs.length) return
  const revisions = new Map(restoredPlaces.peek())
  for (const tab of tabs) {
    keepLatest(revisions, tab, (revisions.get(tab) ?? 0) + 1, 32)
  }
  restoredPlaces.value = revisions
}
