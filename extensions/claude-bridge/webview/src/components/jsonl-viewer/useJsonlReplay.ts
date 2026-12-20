import { useEffect, useLayoutEffect } from 'preact/hooks'
import type { useBridge } from '../../hooks/useBridge'
import { activeTabId } from '../../signals/tabs'
import { boundTabId } from '../../signals/session-binding'
import { clearRefillDebt, jsonlEntriesByTab, tabNeedsRefill } from '../../signals/jsonl'
import { setReplayProgress } from '../../signals/replay-progress'
import { markOpen } from '../../signals/open-timeline'
import { isClosedTab } from '../../signals/tab-connection-reconcile'
import { completedReplays, clearTabLoad, failTabLoad, OFFLINE_HISTORY_REASON, UNKNOWN_TAB_REASON } from '../../signals/tab-load'
import { takeStartReplay } from '../../lib/start-state'
import { firstScreenShown } from '../../lib/first-screen'

export function useJsonlReplay(
  bridge: ReturnType<typeof useBridge>,
  currentTabId: string | null,
  setReplayingTab: (next: string | null | ((previous: string | null) => string | null)) => void,
): ReadonlySet<string> {
  // Register before passive effects can request an empty replay. Completion is
  // sent once and may arrive synchronously, including immediately after reload.
  useLayoutEffect(
    () =>
      bridge.onJsonlStatus((tabId: string, status: any) => {
        if (isClosedTab(tabId)) return
        if (status?.compacted || status?.replayComplete === false || status?.historyOffline) completedReplays.delete(tabId)
        markOpen(tabId, 'replay-status')
        const p = status?.replayProgress
        if (p && typeof p.sent === 'number' && p.total > 0) {
          markOpen(tabId, 'replay-progress')
          setReplayProgress(tabId, Math.min(99, Math.floor((p.sent / p.total) * 100)))
        }
        if (status?.historyOffline) {
          // The host says the history is on the server and this chat is offline:
          // stop waiting for a replay that only comes after it connects, and let
          // the viewer offer that act. The composer stays usable (typing connects).
          failTabLoad(tabId, OFFLINE_HISTORY_REASON)
          setReplayingTab((previous) => (previous === tabId ? null : previous))
          setReplayProgress(tabId, null)
          if (tabId === activeTabId.value) {
            boundTabId.value = tabId
            markOpen(tabId, 'bound')
            firstScreenShown()
          }
          return
        }
        if (!status?.replayComplete) return
        markOpen(tabId, 'replay-complete')
        // "Nothing will come" for a tab the host does not hold is a failure to
        // show, not an empty conversation.
        setReplayingTab((previous) => (previous === tabId ? null : previous))
        setReplayProgress(tabId, null)
        if (status.unknownTab) {
          completedReplays.delete(tabId)
          failTabLoad(tabId, UNKNOWN_TAB_REASON)
          if (boundTabId.value === tabId) boundTabId.value = null
          if (activeTabId.value === tabId) firstScreenShown()
          return
        }
        clearTabLoad(tabId)
        completedReplays.add(tabId)
        clearRefillDebt(tabId)
        if (tabId !== activeTabId.value) return
        boundTabId.value = tabId
        markOpen(tabId, 'bound')
        // An empty chat has no rows to draw: its screen is up now.
        firstScreenShown()
        ;(window as any).__scrollChatToBottom?.({ onlyIfPinned: true })
      }),
    [],
  )

  useEffect(() => {
    if (!currentTabId) return
    const empty = !jsonlEntriesByTab.value.get(currentTabId)?.length
    // A background completion already bound this empty chat during layout.
    // Refresh it without putting a loading cover back over a usable composer.
    setReplayingTab(empty && !completedReplays.has(currentTabId) ? currentTabId : null)
    if (empty || tabNeedsRefill(currentTabId)) {
      clearTabLoad(currentTabId)
      // The host already sends it, right behind the page's start reply.
      if (!takeStartReplay(currentTabId)) bridge.requestJsonlReplay(currentTabId)
    }
  }, [currentTabId])
  return completedReplays
}
