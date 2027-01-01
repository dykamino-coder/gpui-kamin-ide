import { batch } from '@preact/signals'
import { useEffect } from 'preact/hooks'

import type { KaminBridgeApi, LayoutState, PersistedTabState, StartState, TabInfo } from '@kamin/bridge-contracts/types'

import { subagentTileState, tabJsonlLive } from '../signals/agents'
import { jsonlEntriesByTab, tabNeedsRefill } from '../signals/jsonl'
import { isClosedTab, mergeInitialTabSnapshot, startReadiness } from '../signals/tab-connection-reconcile'
import { tabPromptReady } from '../signals/connection'
import { activeTabId, tabs, applyTabSwitch } from '../signals/tabs'
import {
  hasToken, onePage,
  filePanelVisible,
  filePanelBottomVisible,
  filePanelSplit,
  initializing,
  initFailure,
} from '../signals/ui'
import { askReading, bindReading, dropReplies, takeReading, watchReading, type ReadingAsk } from '../signals/reading'
import { hydrateTurnSteps } from '../signals/turn-steps'
import { hostEditorSelection, hydrateAttachActiveFile } from '../signals/file-viewer'
import { keepModelNames } from '../signals/agent'
import { applyRestoredState, failTabsRestore } from '../lib/tabs-persist'
import { TabsAccountChanged, ensureSavedTabs, savedTabsRead, savedTabsWereRead } from '../lib/tabs-read'
import type { WebviewRole, ToolsSection } from './useBridgeListeners'
import { setFrameRetentionProvider } from '../lib/host-ready'
import { askHost, onPageShown } from '../lib/page-shown'
import { snd } from '../lib/bridge-transport'
import { SEND } from '@kamin/bridge-contracts/page-channels'
import { readWithRetry, ReadTimeoutError } from '../lib/read-with-retry'
import { noteStartReplay, takeStartState } from '../lib/start-state'
import { firstScreenShown } from '../lib/first-screen'
import { buildRendererIncidentSample, countAgentRetention } from '../lib/renderer-incident-sample'
import { errorText, ownErrors } from '../lib/own-errors'

const INCIDENT_SAMPLE_INTERVAL_MS = 15_000

/** Load the workspace and request history for panels that show it. */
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
      askHost(() => snd(
        SEND.reportRendererSample,
        buildRendererIncidentSample(
          role,
          jsonlEntriesByTab.value,
          activeTabId.value,
          undefined,
          countAgentRetention(subagentTileState.value, new Set(tabs.value.map((t) => t.id))),
        ),
      ))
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
      keepModelNames(l?.engineModelNames, (names) => askHost(() => bridge.setLayout({ engineModelNames: names })))
    }

    // What start-up already read survives a retry; `stage` names the step that
    // failed. A failure is shown as such (initFailure), never as "no sessions".
    let config: Awaited<ReturnType<KaminBridgeApi['getConfig']>> | undefined
    let existingTabs: TabInfo[] | undefined
    // From the one start reply, used once; undefined = read it on its own.
    let persisted: PersistedTabState[] | null | undefined
    let startActive: string | null | undefined
    let startWorking: StartState['working']
    let startSwitch: StartState['activeSwitch']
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
        startWorking = start.working
        if (!activeTabId.peek() && start.editor && start.editor.tabId === startActive) hostEditorSelection.value = start.editor
        startSwitch = start.activeSwitch
        onePage.value ??= start.one
        noteStartReplay(start.replayingTabId)
      } catch (error) {
        if (error instanceof ReadTimeoutError) throw error
      }
    }

    let pinsMissing = false
    function missingPins(reason: string): void {
      pinsMissing = true
      failTabsRestore(reason)
    }
    function readPins(): void {
      pinsMissing = false
      void ensureSavedTabs(bridge, applyRestoredState).catch(error => {
        if (disposed || savedTabsWereRead() || error instanceof TabsAccountChanged) return
        missingPins(errorText(error))
      })
    }
    const stopPins = role === 'chat' ? onPageShown(() => {
      if (pinsMissing && !savedTabsWereRead()) readPins()
    }) : undefined

    async function init(): Promise<void> {
      await readStart()
      if (!layoutRequested && !disposed) {
        layoutRequested = true
        const ask = askReading()
        void bridge.getLayout().then(layout => hydrateLayout(ask, layout), () => hydrateLayout(ask))
      }
      // Bound retries so a lost reply cannot leave the loader up forever (INC-2026-0065).
      stage = 'get-config'
      config ??= await readWithRetry('get-config', () => ownErrors(bridge).getConfig())
      hasToken.value = !!(config.serverUrl && config.token)

      stage = 'tab:list'
      existingTabs ??= await readWithRetry('tab:list', () => ownErrors(bridge).listTabs())
      if (existingTabs.length > 0) {
        const previous = tabs.peek()
        batch(() => {
          tabs.value = mergeInitialTabSnapshot(previous, existingTabs!)
          tabPromptReady.value = startReadiness(tabPromptReady.peek(), tabs.value, previous, startWorking)
        })
      }
      stopWatching?.()
      if (!disposed && role === 'chat') stopWatching = watchReading(bridge, existingTabs)
      // The active chat must not wait for a lost reply about pins. An older
      // host sends them separately. A concurrent save shares the same read.
      if (role === 'chat') {
        if (persisted === null) missingPins('the saved tabs could not be read')
        else if (persisted === undefined) readPins()
        else if (persisted.length) applyRestoredState(persisted)
        else savedTabsRead()
        persisted = undefined
      }
      if (existingTabs.length > 0) {
        stage = 'tab:get-active'
        const activeId = startActive !== undefined ? startActive : await readWithRetry('tab:get-active', () => ownErrors(bridge).getActiveTab())
        startActive = undefined
        // A switch during init outranks its older reply. The reply wins
        // over an older one: a page hidden during a switch to another folder's chat
        // learns of it here. Without a number (0) it loses to any real switch.
        if (startSwitch) applyTabSwitch(activeId ?? null, startSwitch.seq, startSwitch.generation, startSwitch.receipt)
        else applyTabSwitch(activeId ?? null, 0)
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
    }
    // `shown`: the page already shows sessions, so a re-read keeps them on screen
    // instead of the start-up loader.
    const run = (shown = false): void => {
      initFailure.value = null
      if (!shown) initializing.value = true
      init()
        .catch((error: unknown) => {
          console.error(error)
          initFailure.value = { stage, reason: errorText(error), retry: () => run() }
        })
        .finally(() => {
          initializing.value = false
        })
    }
    run()

    // The page survives folder changes. Reload host state for the new folder.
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
      stopPins?.()
      dropReplies()
      stopWatching?.()
      stopReading?.()
      stopHistory?.()
      unsubFolder?.()
    }
  }, [])
}
