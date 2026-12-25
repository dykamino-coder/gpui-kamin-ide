// What the turn-steps fold needs to know beyond the drawn rows (turn-steps.ts):
// which records the store holds or held. The record chain decides where a turn
// begins, not which prompt row happens to be loaded.

import { cardWaits, type CardWaits } from '../../signals/card-waits'
import { jsonlSeenUuidsByTab } from '../../signals/jsonl'

export interface TurnBoundaryContext {
  known?: (uuid: string) => boolean
  /** The input the fold result depends on (memo key). */
  seen?: Set<string>
  /** The tab's waits on its cards while this page is open. */
  cards?: CardWaits
}

export function turnBoundaryContext(tabId: string | null | undefined): TurnBoundaryContext {
  const seen = tabId ? jsonlSeenUuidsByTab.value.get(tabId) : undefined
  return { known: seen ? (uuid) => seen.has(uuid) : undefined, seen, cards: tabId ? cardWaits.value.get(tabId) : undefined }
}