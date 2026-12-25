import type { useBridge } from '../../hooks/useBridge'
import { clearTabLoad, OFFLINE_HISTORY_REASON, tabLoadFailures, UNKNOWN_TAB_REASON } from '../../signals/tab-load'
import { activeTabId, tabs } from '../../signals/tabs'

/** Why the history of `tab` did not come, and what its button does about it. */
export function historyLoad(bridge: ReturnType<typeof useBridge>, tab: string | null, setReplaying: (tab: string) => void) {
  const reason = tab ? tabLoadFailures.value.get(tab) : undefined
  const unknown = reason === UNKNOWN_TAB_REASON
  const offline = reason === OFFLINE_HISTORY_REASON
  const kind: 'unknown-tab' | 'offline' | 'failed' = unknown ? 'unknown-tab' : offline ? 'offline' : 'failed'
  const retry = (reconnect: boolean): void => {
    if (!tab || activeTabId.peek() !== tab) return
    // A tab the host does not hold cannot load on retry: close it, which the
    // host confirms with tab:closed and every view drops the row.
    if (unknown) return bridge.closeTab(tab)
    clearTabLoad(tab)
    setReplaying(tab)
    const row = tabs.peek().find((t) => t.id === tab)
    if (!offline && !(reconnect && row?.status === 'connecting' && row.retryAttempt)) return bridge.requestJsonlReplay(tab)
    // Asking the host again would get the same answer: the history only comes
    // over a connection. Connect the chat the way typing does: a restored
    // (dormant) one attaches to its conversation, any other reconnects.
    if (row?.dormant) bridge.warmSession(tab)
    else bridge.reconnectTab(tab)
  }
  return { reason, kind, retry }
}
