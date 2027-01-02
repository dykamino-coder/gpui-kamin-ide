import { useEffect, useLayoutEffect } from 'preact/hooks'
import { askHost } from '../../lib/page-shown'
import type { useBridge } from '../../hooks/useBridge'
import { activeTabId } from '../../signals/tabs'
import { boundTabId } from '../../signals/session-binding'
import { clearRefillDebt, getJsonlEntries, tabNeedsRefill } from '../../signals/jsonl'
import { setReplayProgress } from '../../signals/replay-progress'
import { markOpen } from '../../signals/open-timeline'
import { isClosedTab } from '../../signals/tab-connection-reconcile'
import { askedHistories, askedHistory, completedReplays, copyComes, earlierPrompts, clearTabLoad, failTabLoad, OFFLINE_HISTORY_REASON, openingTab, openingTabs, setCopyEnd, setPartialHistory, setUsageStart, tabLoadFailures, UNKNOWN_TAB_REASON, UNREAD_HISTORY_REASON } from '../../signals/tab-load'
import { afterStart, startReplayDue, takeStartReplay } from '../../lib/start-state'
import { firstScreenShown } from '../../lib/first-screen'

export function useJsonlReplay(
  bridge: ReturnType<typeof useBridge>,
  currentTabId: string | null,
  setReplayingTab: (next: string | null | ((previous: string | null) => string | null)) => void,
  /** Changes when the rows of the chat are wiped for a new transcript. */
  generation = 0,
): ReadonlySet<string> {
  // Register before passive effects can request an empty replay. Completion is
  // sent once and may arrive synchronously, including immediately after reload.
  useLayoutEffect(
    () =>
      bridge.onJsonlStatus((tabId, status) => {
        if (isClosedTab(tabId)) return
        if (status?.answered || status?.replayComplete || status?.historyOffline || status?.status === 'error') askedHistory(tabId, false)
        if (status?.replayComplete !== undefined || status?.compacted || status?.historyOffline || status?.status === 'error') {
          if (status.replayComplete && status.earlierPrompts) earlierPrompts.set(tabId, status.earlierPrompts)
          else earlierPrompts.delete(tabId)
          setUsageStart(tabId, status.replayComplete ? status.noUsageBefore : undefined)
          const pending = status.replayComplete === false && !status.compacted && !status.historyOffline
          openingTab(tabId, pending && (openingTabs.peek().has(tabId) || (!!status.opening && !getJsonlEntries(tabId).length)))
        }
        // The page's own replay begins without it, and its rows are all there are.
        if (status?.copyEnd !== undefined || status?.replayComplete !== undefined || status?.historyOffline || status?.compacted) setCopyEnd(tabId, status.copyEnd)
        if (status?.compacted || status?.replayComplete === false || status?.historyOffline) completedReplays.delete(tabId)
        markOpen(tabId, 'replay-status')
        const p = status?.replayProgress
        if (p && typeof p.sent === 'number' && p.total > 0) {
          markOpen(tabId, 'replay-progress')
          setReplayProgress(tabId, Math.min(99, Math.floor((p.sent / p.total) * 100)))
        }
        if (status?.historyPartial || status?.replayComplete || status?.historyOffline || status?.compacted) setPartialHistory(tabId, status.historyPartial)
        if (status?.historyOffline) {
          const { historyPartial } = status
          const shown = getJsonlEntries(tabId).length > 0
          // Asked again: the loading state stays until the answer.
          if (historyPartial === 'reading' && !shown) return
          // The host says the history is on the server and this chat is offline:
          // stop waiting for a replay that only comes after it connects, and let
          // the viewer offer that act. The composer stays usable (typing connects).
          if (historyPartial && shown) clearTabLoad(tabId)
          else failTabLoad(tabId, historyPartial ? UNREAD_HISTORY_REASON : OFFLINE_HISTORY_REASON)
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
        // This page has asked for the rows of the copy.
        if (copyComes(tabId, getJsonlEntries(tabId))) return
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
        // A nonempty replay still needs Markdown and a laid out feed.
        if (getJsonlEntries(tabId).length) {
          if (boundTabId.peek() === tabId) window.__scrollChatToBottom?.({ onlyIfPinned: true })
          return
        }
        boundTabId.value = tabId
        markOpen(tabId, 'bound')
        // An empty chat has no rows to draw: its screen is up now.
        firstScreenShown()
        window.__scrollChatToBottom?.({ onlyIfPinned: true })
      }),
    [],
  )

  // Before the first frame of the chat: said after it, that frame showed an
  // empty conversation whose history was still to come.
  useLayoutEffect(() => {
    if (!currentTabId) return
    const coming = !getJsonlEntries(currentTabId).length || tabNeedsRefill(currentTabId)
    if (coming) clearTabLoad(currentTabId)
    if (!getJsonlEntries(currentTabId).length || startReplayDue(currentTabId)) askedHistory(currentTabId, true)
    // A completion in the background says only that the replay ended: its rows need
    // not have come to this page. They are asked for below, and until the answer
    // the chat is not called empty.
    setReplayingTab(coming || startReplayDue(currentTabId) ? currentTabId : null)
  }, [currentTabId])

  // The rows of an open chat were wiped and come again, as after a reconnection.
  useLayoutEffect(() => {
    if (!currentTabId || getJsonlEntries(currentTabId).length) return
    if (!completedReplays.has(currentTabId) && !tabLoadFailures.peek().has(currentTabId)) setReplayingTab(currentTabId)
  }, [generation])

  useEffect(() => {
    if (!currentTabId) return
    return afterStart(() => {
      // The host already sends it, right behind the page's start reply.
      const sent = takeStartReplay(currentTabId)
      const held = getJsonlEntries(currentTabId).length && !askedHistories.peek().has(currentTabId)
      if (sent || (held && !tabNeedsRefill(currentTabId))) return
      askHost(() => {
        if (getJsonlEntries(currentTabId).length || tabNeedsRefill(currentTabId)) bridge.requestJsonlReplay(currentTabId)
        else bridge.requestJsonlReplay(currentTabId, 'open')
      })
    })
  }, [currentTabId])
  return completedReplays
}
