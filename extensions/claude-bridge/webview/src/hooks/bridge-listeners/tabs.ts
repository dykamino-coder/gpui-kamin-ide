import { shownTabId } from '../../signals/session-binding'
import { forgetSubmissions } from '../../signals/submissions'
import { askHost } from '../../lib/page-shown'
import { setGeneratingImage } from '../../signals/image-generation'
import { forgetCompaction } from '../../signals/compaction'
import { type TabInfo } from '@kamin/bridge-contracts/types'
import { tabs, activeTabId, pendingPick, pinnedTabs, applyTabSwitch, switchTabLocal, previewChat } from '../../signals/tabs'
import { scheduleSaveTabsState, ghostifyClosedPinned, reclaimGhostIfMatch } from '../../lib/tabs-persist'
import { tabPromptReady } from '../../signals/connection'
import { sidebarMode, activeCustomizePanel } from '../../signals/ui'
import { clearStreamRetry } from '../../signals/stream-retry'
import { forgetTabQuestions } from '../../signals/widgets'
import { forgetCardWaits } from '../../signals/card-waits'
import { clearAgentTabState } from '../../signals/agents'
import { terminalSnapshots } from '../../signals/terminal-snapshots'
import { dropColdOutput } from '../../signals/terminal-cold'
import { forgetTabSignals } from '../../signals/tab-lifetime'
import { pauseStreamingForTab } from '../../signals/jsonl-streaming'
import { forgetJsonlTab } from '../../signals/jsonl'
import { touchTab, sweepTabMemory, forgetTabRecency } from '../../signals/jsonl-eviction'
import { restLeftTabs } from '../../signals/resting-tail'
import { tabScrollMemory } from '../../signals/scroll-memory'
import { settleSegmentNav } from '../../signals/segment-nav'
import { resetToolUsage } from '../../signals/tool-usage'
import {
  applyConnectionEvent,
  forgetTabConnection,
  isClosedTab,
  reconcilePromptReadiness,
  reconcileCreatedTab,
  reconcileTabSnapshot,
} from '../../signals/tab-connection-reconcile'
import { TabListSync } from '../../signals/tab-list-sync'
import type { Activity } from './activity'
import type { ListenerPage } from './page'
import type { Replays } from './transcript'

/** The tab list, its order of switches, and what a tab owns in this view. */
export function listenToTabs({ bridge, panel }: ListenerPage, { cancelPrompt, forgetActivitySource }: Activity, { dropReplay }: Replays) {
  let hasTabSnapshot = false
  // Tools and Customize follow the same events, sometimes before their start
  // reply. Only the chat page owns the list of pins and its order.
  const ownsPins = panel === 'chat'

  const unsubTabCreated = bridge.onTabCreated((tab: TabInfo) => {
    if (!tabs.value.find(t => t.id === tab.id)) {
      const returning = isClosedTab(tab.id)
      const decorated = { ...reconcileCreatedTab(tab), pinned: pinnedTabs.value.has(tab.id) }
      tabs.value = [...tabs.value, decorated]
      if (returning && panel === 'toolsUsage') askHost(() => bridge.requestBoundaries?.(tab.id))
      if (ownsPins) scheduleSaveTabsState()
    }
    // If this tab resumes a pinned conversation that had gone cold, reclaim
    // the ghost entry: carry pin + top-strip slot onto the new tab id.
    if (ownsPins) reclaimGhostIfMatch(tab)
    // NOT set here: createTab emits a sequenced `tab:switched` right after
    // `tab:created`, and that is the single authority for activeTabId. Setting
    // it here too — unsequenced — let a late `tab:created` for a session the
    // user already left clobber a newer switch (the overtake bug's second
    // vector). The switched handler below owns it.
    // The jump-out-of-Customize on tab creation moved to the switched handler:
    // warm-pool BACKGROUND resumes also emit `tab:created`, and yanking the
    // user out of Customize for a tab they never asked to see was wrong.
  })

  // Everything a tab owns in this view ends with it — whether the host says
  // so with `tab:closed` or by leaving it out of a tab-list snapshot.
  const releaseTab = (tabId: string, closedTab: TabInfo | undefined, remaining: TabInfo[]): void => {
    forgetActivitySource(tabId)
    terminalSnapshots.close(tabId)
    dropColdOutput(tabId)
    forgetTabConnection(tabId)
    forgetSubmissions(tabId)
    setGeneratingImage(tabId, false)
    forgetTabSignals(tabId)
    forgetJsonlTab(tabId)
    tabScrollMemory.delete(tabId)
    settleSegmentNav(tabId)
    clearAgentTabState(tabId)
    dropReplay(tabId)
    forgetTabRecency(tabId)
    resetToolUsage(tabId)
    // Closing the tab cancels its questions (the host drops their pending
    // answers); nothing else is touched.
    forgetTabQuestions(tabId)
    forgetCardWaits(tabId)
    // If a pinned tab was closed, keep the pin alive as a ghost so the chip
    // stays in the top strip and the user can click to resume the session.
    if (ownsPins && closedTab && pinnedTabs.value.has(tabId)) {
      ghostifyClosedPinned(closedTab)
      const next = new Set(pinnedTabs.value)
      next.delete(tabId)
      pinnedTabs.value = next
    }
    if (ownsPins) scheduleSaveTabsState()
    hasTabSnapshot = true
    // A hidden page can receive the list before the current switch. Dropping
    // a chat cannot manufacture a click on the last item in insertion order.
    if (activeTabId.value === tabId) {
      // The visible tab can still be the previous preview while a cold click waits.
      const pick = pendingPick.peek()
      if (pick?.choice && pick.tab !== tabId) activeTabId.value = null
      else switchTabLocal(null)
      if (!remaining.length) sidebarMode.value = 'sessions'
    }
  }

  const applyTabList = (newTabs: TabInfo[]): void => {
    hasTabSnapshot = true
    const returning = panel === 'toolsUsage' ? newTabs.filter(tab => isClosedTab(tab.id)) : []
    const pinSet = pinnedTabs.value
    const reconciled = reconcileTabSnapshot(newTabs)
    const previous = tabs.peek()
    const held = new Set(reconciled.map(t => t.id))
    const dropped = tabs.value.filter(t => !held.has(t.id))
    tabs.value = reconciled.map(t => ({ ...t, pinned: pinSet.has(t.id) }))
    for (const tab of reconciled) {
      if (tab.status === 'disconnected' || tab.status === 'error') pauseStreamingForTab(tab.id)
    }
    for (const gone of dropped) releaseTab(gone.id, gone, tabs.value)
    // A chat may return to the list with no new status or rows.
    for (const tab of returning) askHost(() => bridge.requestBoundaries?.(tab.id))
    tabPromptReady.value = reconcilePromptReadiness(tabPromptReady.value, reconciled, previous)
  }

  const tabList = new TabListSync({
    snapshot: () => typeof bridge.listTabSnapshot === 'function' ? bridge.listTabSnapshot() : bridge.listTabs(),
    current: () => tabs.peek(),
    apply: applyTabList,
    warn: (message, error) => console.warn(message, error),
  })

  const unsubTabClosed = bridge.onTabClosed((tabId: string) => {
    const closedTab = tabs.value.find(t => t.id === tabId)
    const remaining = tabs.value.filter(t => t.id !== tabId)
    tabs.value = remaining
    releaseTab(tabId, closedTab, remaining)
  })

  const shell = typeof window === 'undefined' ? undefined : window as Window & {
    __kaminPick?: typeof previewChat
    __kaminDisplayed?: () => string | null
  }
  if (shell && ownsPins) {
    shell.__kaminPick = previewChat
    shell.__kaminDisplayed = () => shownTabId.peek()
  }
  const unsubTabSwitched = bridge.onTabSwitched((tabId, seq, generation, receipt) => {
    // Reject a switch the user has already moved past (see applyTabSwitch).
    // A stale one must not touch recency or trigger an eviction sweep either.
    if (tabId && isClosedTab(tabId)) return
    if (!applyTabSwitch(tabId, seq, generation, receipt)) return
    if (tabId === null) return // the host has no tab: nothing to reveal
    // The tab shown must be in the page's list (its title, state, commands).
    tabList.ensure(tabId)
    // A tab becoming ACTIVE while the user sits in Customize pulls them back
    // to the chat — covers renderer paths and OS-level entry points (Explorer
    // "Open Claude Bridge" calls createTab in the main process directly).
    // Lives here, not on `tab:created`: background warm-pool resumes create
    // tabs without switching, and those must not yank the user anywhere.
    if (sidebarMode.value === 'customize') {
      sidebarMode.value = 'sessions'
      activeCustomizePanel.value = null
    }
    // Switching is when retained transcripts can be released: the tab we just
    // left is now a background tab, and the one we arrived at refills itself
    // if it was evicted earlier.
    touchTab(tabId)
    const evicted = sweepTabMemory(tabId)
    if (evicted.length > 0) console.info('[bridge] released background transcripts', evicted)
    restLeftTabs()
  })

  const unsubTabListChanged = bridge.onTabListChanged((newTabs: TabInfo[], revision?: number, generation?: number) => {
    if (tabList.accept(revision, generation)) applyTabList(newTabs)
  })

  // Connection state
  const unsubConnectionState = bridge.onConnectionStateChange((tabId: string, state) => {
    // `tabs` is written ONLY when something changed: a new array renders every
    // subscriber of this wide signal again (all bubbles of the chat) each time
    // a connection flickers.
    const previous = tabs.peek()
    const applied = applyConnectionEvent(previous, tabId, state)
    tabs.value = applied.tabs
    // A replay ends with the connection sending it: the published tree stays,
    // the staged batches go, and the next connection replays again.
    // A scheduled retry says that too: the connection it follows is gone.
    if (applied.accepted && (state.status === 'disconnected' || state.status === 'error' || state.nextRetryAt !== undefined)) {
      cancelPrompt(tabId)
      pauseStreamingForTab(tabId)
      forgetCompaction(tabId)
      clearStreamRetry(tabId)
      dropReplay(tabId)
    }
    // A stale state must not execute the promptReady side effect after its
    // tab update was rejected by revision/authority ordering.
    if (!applied.accepted) return

    // Once the tab reaches "connected", assume the CLI prompt is ready by
    // default. Otherwise we sit in isBusy until the ❯ glyph is spotted or
    // an OSC-based idle signal arrives, which can take ~30s on cold-start
    // and leaves the Stop button stuck in place.
    tabPromptReady.value = reconcilePromptReadiness(tabPromptReady.value, [{
      id: tabId, status: state.status, connectionAuthority: state.authority, sessionId: state.sessionId,
    }], previous)
  })

  const unsubSessionTitle = bridge.onSessionTitle((tabId: string, title: string) => {
    // Only on a real change (see above): the title is also sent when it is the same.
    const cur = tabs.value.find(t => t.id === tabId)
    if (!cur || cur.sessionTitle === title) return
    tabs.value = tabs.value.map(t =>
      t.id === tabId ? { ...t, sessionTitle: title } : t
    )
  })

  return {
    /** Whether the host has named its tabs yet. */
    hasSnapshot: () => hasTabSnapshot,
    pull: () => tabList.pull(),
    dispose: () => {
      if (shell?.__kaminPick === previewChat) {
        delete shell.__kaminPick
        delete shell.__kaminDisplayed
      }
      tabList.dispose()
      unsubTabCreated()
      unsubTabClosed()
      unsubTabSwitched()
      unsubTabListChanged()
      unsubConnectionState()
      unsubSessionTitle()
    },
  }
}
