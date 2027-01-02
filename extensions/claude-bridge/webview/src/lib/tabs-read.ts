// The list on disk holds every pin and the order of the tabs. A page writes it
// whole, so a page that has not read it must not write: it would put its empty
// list in place of the person's.
import type { PersistedTabState } from '@kamin/bridge-contracts/types'
import { ownErrors } from './own-errors'
import { readWithRetry } from './read-with-retry'

type Reader = { restoreTabsState?: () => Promise<PersistedTabState[] | null> }

/** A pending read belongs to the account that started it. */
export class TabsAccountChanged extends Error {}

let read = false
let asking: Promise<void> | undefined
let finish: (() => void) | undefined

export const savedTabsWereRead = (): boolean => read
/** A list asked for again, as for another folder, is older than a pin or a move
 *  that is not on disk yet, or was made since: the page is about to write its own. */
type Pins = { dirty: number; saved: number }
let asked: number | null = null
const onDisk = ({ dirty, saved }: Pins): number | null => dirty === saved ? dirty : null
export const asksSavedTabs = (pins: Pins): void => { asked = onDisk(pins) }
export const takesSavedTabs = (pins: Pins): boolean => !read || (asked !== null && asked === onDisk(pins))
export const savedTabsRead = (): void => {
  read = true
  finish?.()
}
/** The list of another account: this page has not seen it. */
export const savedTabsUnread = (): void => {
  read = false
  asking = undefined
  finish?.()
  finish = undefined
}

/** For start-up or a save: the list, if this page has not got it. Rejects when it cannot be read. */
export function ensureSavedTabs(bridge: Reader, apply: (saved: PersistedTabState[]) => void): Promise<void> {
  if (read || !bridge.restoreTabsState) return Promise.resolve()
  if (asking) return asking
  // A tab event can precede view:start. Its list is enough to unblock the
  // save and stop the retries, even when the separate reply never arrives.
  const supplied = new Promise<void>(resolve => { finish = resolve })
  const request = readWithRetry('tabs:restore-state', () =>
    Promise.race([ownErrors(bridge).restoreTabsState!(), supplied]),
  ).then(saved => {
    if (asking !== request) throw new TabsAccountChanged('the account changed while reading saved tabs')
    if (read) return
    if (!Array.isArray(saved)) throw new Error('the saved tabs could not be read')
    apply(saved)
  }).finally(() => {
    if (asking === request) {
      asking = undefined
      finish = undefined
    }
  })
  asking = request
  return request
}
