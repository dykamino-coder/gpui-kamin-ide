import { signal } from '@preact/signals'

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
    const revision = revisions.get(tab) ?? 0
    revisions.delete(tab)
    revisions.set(tab, revision + 1)
  }
  while (revisions.size > 32) revisions.delete(revisions.keys().next().value!)
  restoredPlaces.value = revisions
}
