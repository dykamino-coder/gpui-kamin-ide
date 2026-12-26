import type { TurnBoundaryContext } from '@kamin/bridge-client/chat-view'
import { cardWaits } from '../../signals/card-waits'
import { jsonlSeenUuidsByTab } from '../../signals/jsonl'

export function turnBoundaryContext(tabId: string | null | undefined): TurnBoundaryContext {
  const seen = tabId ? jsonlSeenUuidsByTab.value.get(tabId) : undefined
  return { known: seen ? (uuid) => seen.has(uuid) : undefined, seen, cards: tabId ? cardWaits.value.get(tabId) : undefined }
}