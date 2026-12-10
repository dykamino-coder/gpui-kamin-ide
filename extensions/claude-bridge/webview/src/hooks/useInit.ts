import { skillCommands } from '../lib/session-commands'
import { useEffect } from 'preact/hooks'

import type { KaminBridgeApi, PersistedTabState, TabInfo } from '../../shared/types'

// Signals
import { activeTabId, tabs, applyTabSwitch } from '../signals/tabs'
import {
  sidebarMode,
  activeCustomizePanel,
  installedSkills,
  hasToken,
  filePanelVisible,
  filePanelBottomVisible,
  filePanelSplit,
  initializing,
  initFailure,
} from '../signals/ui'
import { hydrateHideSystemLines } from '../signals/system-lines'
import { hydrateTurnSteps } from '../signals/turn-steps'
import { keepModelNames } from '../signals/agent'
import { applyRestoredState, failTabsRestore } from '../lib/tabs-persist'
import type { WebviewRole } from './useBridgeListeners'
import { setFrameRetentionProvider } from '../lib/host-ready'
import { jsonlEntriesByTab } from '../signals/jsonl'
import { mergeInitialTabSnapshot } from '../signals/tab-connection-reconcile'
import { snd } from '../lib/bridge-transport'
import { readWithRetry, ReadTimeoutError } from '../lib/read-with-retry'
import { noteStartReplay, takeStartState } from '../lib/start-state'
import { firstScreenShown } from '../lib/first-screen'
import { buildRendererIncidentSample, countAgentRetention } from '../lib/renderer-incident-sample'
import { subagentTileState } from '../signals/agents'

const INCIDENT_SAMPLE_INTERVAL_MS = 15_000

/**
 * Runs the one-time initialization logic on mount:
 * - Fetches existing tabs from the bridge
 * - Sets the active tab
 * - Requests tree update and JSONL replay
 * - Falls back to customize/settings only if no config exists (first launch)
 */
export function useInit(bridge: KaminBridgeApi, role: WebviewRole = 'chat'): void {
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
        'diag:renderer-sample',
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
    // Load installed skills so the slash-command autocomplete can surface them.
    // CLI's `findCommand` (src/commands.ts) accepts either the canonical
    // `<pluginName>:<cmdSlug>` form (its `cmd.name`) or `userFacingName()`
    // which is `frontmatter.name ?? cmd.name`. We mirror the CLI's own
    // typeahead: when the plugin author supplied `name:` in frontmatter, use
    // that short form (matches what the CLI prints); otherwise use the
    // canonical `<pluginName>:<slug>` form. No `/plugin:` prefix — CLI has
    // no such prefix and would reject it.
    //
    // Collision handling — mirrors CLI semantics (formatDescriptionWithSource
    // in src/commands.ts:728): when two plugins both ship a command with the
    // same frontmatter `name`, both rows stay in the list (CLI intentionally
    // does not deduplicate — see commentary in commandSuggestions.ts:476) and
    // the description is prefixed with `(pluginName)` to disambiguate. On top
    // of that we do one thing CLI can't: for the SECOND+ colliding row we
    // switch the inserted slash text to the canonical `<plugin>:<slug>` form,
    // which `findCommand` also accepts — so picking the "right" row routes to
    // the right plugin instead of silently hitting whichever one CLI loaded
    // first.
    const loadSkills = (): void => {
      bridge
        .listSkills()
        .then((list) => {
          installedSkills.value = skillCommands(list)
        })
        .catch(() => {
          /* skills dir may not exist yet */
        })
    }
    loadSkills()

    // Hydrate persisted file-panel visibility + split. The width itself
    // is hydrated inside FilePanel.tsx so it can compute the intended
    // ratio against the live viewport at the same moment, instead of
    // racing the panel's own mount.
    bridge
      .getLayout()
      .then((l) => {
        if (typeof l?.filePanelVisible === 'boolean') filePanelVisible.value = l.filePanelVisible
        if (typeof l?.filePanelBottomVisible === 'boolean') filePanelBottomVisible.value = l.filePanelBottomVisible
        if (typeof l?.filePanelSplit === 'number' && l.filePanelSplit > 0 && l.filePanelSplit < 1)
          filePanelSplit.value = l.filePanelSplit
        if (typeof l?.hideSystemLines === 'boolean') hydrateHideSystemLines(l.hideSystemLines)
        hydrateTurnSteps(l?.turnSteps)
        keepModelNames(l?.engineModelNames, (names) => bridge.setLayout({ engineModelNames: names }))
      })
      .catch(() => {
        /* first run: defaults stand */
        keepModelNames(undefined, (names) => bridge.setLayout({ engineModelNames: names }))
      })

    // What start-up already read survives a retry; `stage` names the step that
    // failed. A failure is shown as such (initFailure), never as "no sessions".
    let config: Awaited<ReturnType<KaminBridgeApi['getConfig']>> | undefined
    let existingTabs: TabInfo[] | undefined
    // From the one start reply, used once; undefined = read it on its own.
    let persisted: PersistedTabState[] | null | undefined
    let startActive: string | null | undefined
    let startedOnce = false
    let stage = 'get-config'

    // The reads below in one reply (lib/start-state.ts). A host without it
    // (an older one) answers with an error: then each is read on its own.
    async function readStart(): Promise<void> {
      if (config && existingTabs) return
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
          return bridge.getStartState!()
        })
        config = start.config
        existingTabs = start.tabs
        persisted = start.persisted
        startActive = start.activeTabId
        noteStartReplay(start.replayingTabId)
      } catch (error) {
        if (error instanceof ReadTimeoutError) throw error
      }
    }

    async function init(): Promise<void> {
      await readStart()
      // Start-up reads are re-asked when a reply is lost (INC-2026-0065): a lost
      // reply used to keep `initializing` true — the loader — forever.
      // Seed the gate signal first so NoTokenGateModal can decide to render
      // before any tab/jsonl work. If there's no token, the gate appears
      // immediately on top of everything; the rest of init still runs so
      // saved tabs are ready to display once the user unblocks.
      stage = 'get-config'
      config ??= await readWithRetry('get-config', () => bridge.getConfig())
      hasToken.value = !!(config.serverUrl && config.token)

      stage = 'tab:list'
      existingTabs ??= await readWithRetry('tab:list', () => bridge.listTabs())
      const initialTabs = mergeInitialTabSnapshot(tabs.value, existingTabs)
      if (existingTabs.length > 0) {
        tabs.value = initialTabs
      }
      // Always restore persisted state, even when there are no live tabs —
      // a user who restarts the app with all tabs closed still needs their
      // pinned chips (as ghosts) so they can click to revive sessions.
      // Token mismatch returns [] which naturally resets pinned state.
      try {
        const saved = persisted !== undefined ? persisted : await readWithRetry('tabs:restore-state', () => bridge.restoreTabsState())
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
        const activeId = startActive !== undefined ? startActive : await readWithRetry('tab:get-active', () => bridge.getActiveTab())
        startActive = undefined
        // Через seq-guard (seq=0 проигрывает ЛЮБОМУ реальному switch): между
        // await'ами init мог прилететь tab:switched, и прямая запись затирала
        // его stale-значением — кадр «не тот чат» после reload (аудит #70 C8).
        const shownId = activeId || existingTabs[0].id
        applyTabSwitch(shownId, 0)
        bridge.requestTreeUpdate()
        // The customize sections render none of the conversation and the host
        // withholds jsonl from them — a replay they can't receive is a full
        // server-side transcript re-read per section (×10) thrown away. Only the
        // panels that consume the stream ask for it.
        // The chat's own viewer asks the tab it shows (useJsonlReplay), and
        // each other tab when it is shown: their histories sent ahead filled
        // the page's message line while the shown chat's was arriving. After a
        // folder switch the chat asks again for the chat it now shows.
        if (role === 'chat') {
          if (startedOnce) bridge.requestJsonlReplay(shownId)
        } else if (role !== 'customize') {
          try {
            bridge.requestJsonlReplay()
          } catch {
            /* preload not yet rebuilt */
          }
        }
        startedOnce = true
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
      installedSkills.value = []
      config = undefined
      existingTabs = undefined
      persisted = undefined
      startActive = undefined
      loadSkills()
      run(true)
    })
    return () => {
      unsubFolder?.()
    }
  }, [])
}
