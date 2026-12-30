import { askHost } from '../../lib/page-shown'
import { tabJsonlLive } from '../../signals/agents'
import { getJsonlEntries } from '../../signals/jsonl'
import { missedRows, tabNeedsRefill } from '../../signals/jsonl-window'
import { isClosedTab } from '../../signals/tab-connection-reconcile'
import { activeTabId } from '../../signals/tabs'
import type { ListenerPage } from './page'

/** Chats that went on while this page was hidden. The one it shows is asked for
 *  now, another when it is shown; one it holds nothing of is read anyway. */
export function listenToMissedRows({ bridge, history }: ListenerPage): () => void {
  if (!history || !bridge.onRowsMissed) return () => {}
  return bridge.onRowsMissed((tabIds, due) => {
    for (const tabId of tabIds) {
      if (isClosedTab(tabId) || (!getJsonlEntries(tabId).length && !tabJsonlLive.peek().has(tabId))) continue
      const known = tabNeedsRefill(tabId)
      missedRows(tabId)
      if (!known && !due && tabId === activeTabId.peek()) askHost(() => bridge.requestJsonlReplay(tabId))
    }
  })
}
