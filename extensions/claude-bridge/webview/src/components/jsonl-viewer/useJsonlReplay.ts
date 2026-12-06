import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import type { useBridge } from '../../hooks/useBridge'
import { activeTabId } from '../../signals/tabs'
import { boundTabId } from '../../signals/session-binding'
import { clearRefillDebt, jsonlEntriesByTab, tabNeedsRefill } from '../../signals/jsonl'
import { setReplayProgress } from '../../signals/replay-progress'
import { markOpen } from '../../signals/open-timeline'
import { clearTabLoad, failTabLoad, UNKNOWN_TAB_REASON } from '../../signals/tab-load'

export function useJsonlReplay(
  bridge: ReturnType<typeof useBridge>,
  currentTabId: string | null,
  setReplayingTab: (next: string | null | ((previous: string | null) => string | null)) => void,
) {
  const done = useRef(new Set<string>())
  // Register before passive effects can request an empty replay. Completion is
  // sent once and may arrive synchronously, including immediately after reload.
  useLayoutEffect(
    () =>
      bridge.onJsonlStatus((tabId: string, status: any) => {
        markOpen(tabId, 'replay-status')
        const p = status?.replayProgress
        if (p && typeof p.sent === 'number' && p.total > 0) {
          markOpen(tabId, 'replay-progress')
          setReplayProgress(tabId, Math.min(99, Math.floor((p.sent / p.total) * 100)))
        }
        if (!status?.replayComplete) return
        markOpen(tabId, 'replay-complete')
        // "Nothing will come" for a tab the host does not hold is a failure to
        // show, not an empty conversation.
        if (status.unknownTab) failTabLoad(tabId, UNKNOWN_TAB_REASON)
        else clearTabLoad(tabId)
        done.current.add(tabId)
        setReplayingTab((previous) => (previous === tabId ? null : previous))
        setReplayProgress(tabId, null)
        clearRefillDebt(tabId)
        if (tabId !== activeTabId.value) return
        boundTabId.value = tabId
        markOpen(tabId, 'bound')
        ;(window as any).__scrollChatToBottom?.({ onlyIfPinned: true })
      }),
    [],
  )

  useEffect(() => {
    if (!currentTabId) return
    const empty = !jsonlEntriesByTab.value.get(currentTabId)?.length
    setReplayingTab(empty ? currentTabId : null)
    if (empty || tabNeedsRefill(currentTabId)) {
      clearTabLoad(currentTabId)
      bridge.requestJsonlReplay(currentTabId)
    }
  }, [currentTabId])
  return done
}
