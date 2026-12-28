import { useEffect } from 'preact/hooks'

import type { KaminBridgeApi, LayoutState, PersistedTabState, TabInfo } from '@kamin/bridge-contracts/types'

import { tabJsonlLive } from '../signals/agents'
import { tabNeedsRefill } from '../signals/jsonl'
import { isClosedTab } from '../signals/tab-connection-reconcile'
import { activeTabId, tabs, applyTabSwitch } from '../signals/tabs'
import {
  hasToken,
  filePanelVisible,
  filePanelBottomVisible,
  filePanelSplit,
  initializing,
  initFailure,
} from '../signals/ui'
import { askReading, bindReading, dropReplies, takeReading, watchReading, type ReadingAsk } from '../signals/reading'
import { hydrateTurnSteps } from '../signals/turn-steps'
import { hydrateAttachActiveFile } from '../signals/file-viewer'
import { keepModelNames } from '../signals/agent'
import { applyRestoredState, failTabsRestore } from '../lib/tabs-persist'
import type { WebviewRole, ToolsSection } from './useBridgeListeners'
import { setFrameRetentionProvider } from '../lib/host-ready'
import { jsonlEntriesByTab } from '../signals/jsonl'
import { mergeInitialTabSnapshot } from '../signals/tab-connection-reconcile'
import { snd } from '../lib/bridge-transport'
import { SEND } from '@kamin/bridge-contracts/page-channels'
import { readWithRetry, ReadTimeoutError } from '../lib/read-with-retry'
import { noteStartReplay, takeStartState } from '../lib/start-state'
import { firstScreenShown } from '../lib/first-screen'
import { buildRendererIncidentSample, countAgentRetention } from '../lib/renderer-incident-sample'
import { subagentTileState } from '../signals/agents'
import { ownErrors } from '../lib/own-errors'

const INCIDENT_SAMPLE_INTERVAL_MS = 15_000

/**
 * Runs the one-time initialization logic on mount:
 * - Fetches existing tabs from the bridge
 * - Sets the active tab
 * - Requests history only in panels rendering transcript data
 * - Falls back to customize/settings only if no config exists (first launch)
 */
export function useInit(bridge: KaminBridgeApi, role: WebviewRole = 'chat', section?: ToolsSection): void {
  useEffect(() => {
    // Name what THIS panel retains in freeze/OOM reports. The shared heap number
    // is identical from every panel (one same-origin renderer), so counts are the
    // only attributable signal — see FrameRetention in lib/host-ready.
    setFrameRetentionProvider(() => {
      let entries = 0
      const store = jsonlEntriesByTab.value
      for (const list of store.values()) entries += list.length
      return { role, tabs: store.size, entries }
    })
  }, [role])

  useEffect(() => {
    const report = (): void => {
      snd(
        SEND.reportRendererSample,
        buildRendererIncidentSample(
          role,
          jsonlEntriesByTab.value,
          activeTabId.value,
          undefined,
          countAgentRetention(subagentTileState.value, new Set(tabs.value.map((t) => t.id))),
        ),
      )
    }
    report()
    const timer = window.setInterval(report, INCIDENT_SAMPLE_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [role])

  useEffect(() => {
    let stopWatching: (() => void) | undefined
    const stopReading = role === 'chat' ? bindReading(bridge) : undefined
    // Restore names before publishing the first tab. Older hosts still
    // deliver the layout separately, without delaying the rest of startup.
    function hydrateLayout(ask: ReadingAsk, l?: LayoutState, owners?: TabInfo[]): void {
      if (typeof l?.filePanelVisible === 'boolean') filePanelVisible.value = l.filePanelVisible
      if (typeof l?.filePanelBottomVisible === 'boolean') filePanelBottomVisible.value = l.filePanelBottomVisible
      if (typeof l?.filePanelSplit === 'number' && l.filePanelSplit > 0 && l.filePanelSplit < 1)
        filePanelSplit.value = l.filePanelSplit
      hydrateTurnSteps(l?.turnSteps, ask.since)
      hydrateAttachActiveFile(l?.attachActiveFile)
      if (role === 'chat') takeReading(ask, l?.reading, owners)
      keepModelNames(l?.engineModelNames, (names) => bridge.setLayout({ engineModelNames: names }))
    }

    // What start-up already read survives a retry; `stage` names the step that
    // failed. A failure is shown as such (initFailure), never as "no sessions".
    let config: Awaited<ReturnType<KaminBridgeApi['getConfig']>> | undefined
    let existingTabs: TabInfo[] | undefined
    // From the one start reply, used once; undefined = read it on its own.
    let persisted: PersistedTabState[] | null | undefined
    let startActive: string | null | undefined
    let startSwitch: { seq: number; generation: number } | undefined
    let startedOnce = false
    let stopHistory: (() => void) | undefined
    let disposed = false
    let ticket = 0
    function showHistory(id: string | null): void {
      const current = ++ticket
      if (!id) return
      // A burst of switches only needs the final tab. Eviction can remove
      // task rows while the stream is still live.
      queueMicrotask(() => {
        if (disposed || current !== ticket || activeTabId.peek() !== id || isClosedTab(id)) return
        if (tabJsonlLive.peek().has(id) && !tabNeedsRefill(id)) return
        try { bridge.requestJsonlReplay(id) } catch (error) {
          console.warn('[bridge] tool history request failed', error)
        }
      })
    }
    let layoutRequested = false
    let stage = 'get-config'

    // The reads below in one reply (lib/start-state.ts). A host without it
    // (an older one) answers with an error: then each is read on its own.
    async function readStart(): Promise<void> {
      if (config && existingTabs) return
      const ask = askReading()
      const asked = takeStartState()
      if (!asked && !bridge.getStartState) return
      stage = 'view:start'
      let first = !!asked
      try {
        const start = await readWithRetry('view:start', () => {
          if (first) {
            first = false
            return asked!
          }
          return ownErrors(bridge).getStartState!()
        })
        if (start.layout) {
          hydrateLayout(ask, start.layout, start.tabs)
          layoutRequested = true
        }
        config = start.config
        existingTabs = start.tabs
        persisted = start.persisted
        startActive = start.activeTabId
        startSwitch = start.activeSwitch
        noteStartReplay(start.replayingTabId)
      } catch (error) {
        if (error instanceof ReadTimeoutError) throw error
      }
    }

    async function init(): Promise<void> {
      await readStart()
      if (!layoutRequested && !disposed) {
        layoutRequested = true
        const ask = askReading()
        void bridge.getLayout().then(layout => hydrateLayout(ask, layout), () => hydrateLayout(ask))
      }
      // Start-up reads are re-asked when a reply is lost (INC-2026-0065): a lost
      // reply used to keep `initializing` true — the loader — forever.
      // Resolve the token gate before loading tabs and history.
      stage = 'get-config'
      config ??= await readWithRetry('get-config', () => ownErrors(bridge).getConfig())
      hasToken.value = !!(config.serverUrl && config.token)

      stage = 'tab:list'
      existingTabs ??= await readWithRetry('tab:list', () => ownErrors(bridge).listTabs())
      if (existingTabs.length > 0) tabs.value = mergeInitialTabSnapshot(tabs.value, existingTabs)
      stopWatching?.()
      if (!disposed && role === 'chat') stopWatching = watchReading(bridge, existingTabs)
      // Always restore persisted state, even when there are no live tabs —
      // a user who restarts the app with all tabs closed still needs their
      // pinned chips (as ghosts) so they can click to revive sessions.
      // Token mismatch returns [] which naturally resets pinned state.
      try {
        const saved = persisted !== undefined ? persisted : await readWithRetry('tabs:restore-state', () => ownErrors(bridge).restoreTabsState())
        persisted = undefined
        if (saved === null) throw new Error('the saved tabs could not be read')
        if (Array.isArray(saved) && saved.length > 0) {
          applyRestoredState(saved)
        }
      } catch (error) {
        // The sessions still open; what could not be read is the saved pins and
        // order — said so, not passed off as "nothing was pinned".
        failTabsRestore(error instanceof Error ? error.message : String(error))
      }
      if (existingTabs.length > 0) {
        stage = 'tab:get-active'
        const activeId = startActive !== undefined ? startActive : await readWithRetry('tab:get-active', () => ownErrors(bridge).getActiveTab())
        startActive = undefined
        // Through the seq guard: tab:switched can come between the awaits of init,
        // and a direct write would replace it with the old value and show the wrong
        // chat after a reload. The reply has the number of its own switch, so it wins
        // over an older one: a page hidden during a switch to another folder's chat
        // learns of it here. Without a number (0) it loses to any real switch.
        if (activeId && startSwitch) applyTabSwitch(activeId, startSwitch.seq, startSwitch.generation)
        else applyTabSwitch(activeId || existingTabs[0].id, 0)
        startSwitch = undefined
        // The chat viewer handles cold start. Refresh its visible tab on folder changes.
        const active = activeTabId.peek()
        if (role === 'chat' && startedOnce && active) bridge.requestJsonlReplay(active)
        startedOnce = true
      }
      if (!disposed && role === 'tools' && section !== 'console') {
        stopHistory?.()
        stopHistory = activeTabId.subscribe(showHistory)
      }
      // No chat to draw: nothing the page asks waits for one.
      if (existingTabs.length === 0) firstScreenShown()
      // First launch with no token: the NoTokenGateModal covers the whole UI,
      // so we leave navigation on the default sessions view — after the user
      // creates a token the gate drops and they land in the chat immediately.
    }
    // `shown`: the page already shows sessions, so a re-read keeps them on screen
    // instead of the start-up loader.
    const run = (shown = false): void => {
      initFailure.value = null
      if (!shown) initializing.value = true
      init()
        .catch((error: unknown) => {
          console.error(error)
          initFailure.value = { stage, reason: error instanceof Error ? error.message : String(error), retry: () => run() }
        })
        .finally(() => {
          initializing.value = false
        })
    }
    run()

    // The page is kept across a switch of the open folder (window-scoped view).
    // What came from the previous folder is dropped and read again by the same
    // reads a cold start makes; tab content follows the switch to the new chat.
    const unsubFolder = bridge.onWorkspaceFolderChanged?.(() => {
      dropReplies()
      stopHistory?.()
      ticket++
      config = undefined
      existingTabs = undefined
      persisted = undefined
      startActive = undefined
      startSwitch = undefined
      run(true)
    })
    return () => {
      disposed = true
      dropReplies()
      stopWatching?.()
      stopReading?.()
      stopHistory?.()
      unsubFolder?.()
    }
  }, [])
}
