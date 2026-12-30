// The list on disk holds every pin and the order of the tabs. A page writes it
// whole, so a page that has not read it must not write: it would put its empty
// list in place of the person's.
import type { PersistedTabState } from '@kamin/bridge-contracts/types'
import { ownErrors } from './own-errors'
import { readWithRetry } from './read-with-retry'

type Reader = { restoreTabsState?: () => Promise<PersistedTabState[] | null> }

let read = false
let asking: Promise<void> | undefined

export const savedTabsWereRead = (): boolean => read
export const savedTabsRead = (): void => { read = true }
/** The list of another account: this page has not seen it. */
export const savedTabsUnread = (): void => { read = false }

/** Before a save: the list, if this page has not got it. Rejects when it cannot be read. */
export function readBeforeSave(bridge: Reader, apply: (saved: PersistedTabState[]) => void): Promise<void> {
  if (read || !bridge.restoreTabsState) return Promise.resolve()
  return asking ??= readWithRetry('tabs:restore-state', () => ownErrors(bridge).restoreTabsState!()).then(saved => {
    if (!Array.isArray(saved)) throw new Error('the saved tabs could not be read')
    if (!read) apply(saved)
  }).finally(() => { asking = undefined })
}