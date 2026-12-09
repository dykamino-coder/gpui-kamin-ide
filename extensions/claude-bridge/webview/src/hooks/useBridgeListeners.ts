import { installRefusalRestores } from '../lib/refusal-restores'
import { receiveSubmission, noteSubmissionRows, forgetSubmissions, forgetModCapability, shouldToastDelivery, shouldToastNotice, submissions } from '../signals/submissions'
import { dropQueueOnEngineSwitch } from '../signals/queue'
import { forgetCompaction, noteCompactionRows } from '../signals/compaction'
import { forgetOtherEngineUsage, setTabUsage } from '../signals/session-usage'
import { receiveAgentPreferences, receiveEngineAccount, receiveEngineModels, receiveLegacyModels } from '../signals/agent'
import { useEffect, useRef } from 'preact/hooks'

import type { KaminBridgeApi } from '../../shared/types'
import { installWorkspaceFilePanel } from '../signals/workspace-file-panel'
import { LEGACY_ENGINE, type TabInfo, type TreeNode } from '../../shared/types'
import type { ElicitationRequest, PermissionRequest } from '../../shared/types'

// Signals
import { tabs, activeTabId, sessionTree, pinnedTabs, applyTabSwitch, switchTabLocal } from '../signals/tabs'
import { markOpen } from '../signals/open-timeline'
import { scheduleSaveTabsState, ghostifyClosedPinned, reclaimGhostIfMatch } from '../lib/tabs-persist'
import { mcpLoading, tabPromptReady, lastSendAt, reconnectNonce } from '../signals/connection'
import { mcpServers } from '../signals/customize'
import { tabActivity, tabWaiting, sidebarMode, activeCustomizePanel, setTabHibernation } from '../signals/ui'
import { applyEditorSelection, seedEditorSelection } from '../signals/file-viewer'
import { showToast } from '../signals/toasts'
import { activeWidgets, forgetTabQuestions, reopenQuestion, settleQuestion, showQuestion, type WidgetType } from '../signals/widgets'

const QUESTION_KINDS: Record<string, WidgetType> = {
  'permission-request': 'permission', 'elicitation-request': 'elicitation',
  'ask-user-question': 'askUser', 'mcp-elicitation-request': 'mcpElicitation',
}
import { tabAgentTrees, tabJsonlLive, ingestAgentEntries, clearAgentTabState } from '../signals/agents'

// Terminal registry for bridge.onOutput routing
import { terminalSnapshots } from '../signals/terminal-snapshots'
import {
  terminalRegistry,
  resetConsoleForReconnect,
  queueTerminalOutput,
  cancelTerminalOutput,
  setTerminalDocumentHidden,
  setTerminalDrawnReporter,
} from '../signals/terminal-registry'
import { consolesHosted, dropColdOutput, holdColdOutput, restartColdOutput } from '../signals/terminal-cold'

// Agent tree helpers
import { parseAgentEntries, markAllAgentsExited, scheduleCleanup, mergeAgentTree, touchAgentAlive } from './useAgentTree'
import { beginAgentReplay, stageAgentEntries, publishAgentReplay, abandonAgentReplay } from '../signals/agent-replay'

// Queue: auto-send queued messages when CLI becomes idle
import { appendJsonlEntries, applyStreamingEntry, applyStreamingDelta, clearJsonlEntries, forgetJsonlTab, jsonlEntriesByTab, replaceWindowWithSegment, setArchivedView, archivedViewTs, tabOwesHistory } from '../signals/jsonl'
import { setSegmentIndex, dropSegmentIndex, type SegmentIndex } from '../signals/all-segments'
import { setReplayProgress } from '../signals/replay-progress'
import { touchTab, sweepTabMemory, forgetTabRecency } from '../signals/jsonl-eviction'
import { tabScrollMemory } from '../signals/scroll-memory'
import { settleSegmentNav } from '../signals/segment-nav'
import { projectPlanTodoEntries } from '../signals/jsonl-project'
import { recordToolUsage, resetToolUsage } from '../signals/tool-usage'
import { vscodeApi } from '../lib/webview-api'
import {
  applyConnectionEvent,
  ConnectionSnapshotRequestGate,
  forgetTabConnection,
  mergeReconnectTabSnapshot,
  reconcilePromptReadiness,
  reconcileCreatedTab,
  reconcileTabSnapshot,
} from '../signals/tab-connection-reconcile'

/**
 * Sets up ALL bridge.onXxx event listeners and their cleanup.
 * Also fires one-shot queries (isVscodeAvailable, getMcpStatus).
 *
 * This hook is purely side-effectful and returns nothing.
 */
/** Which panel this listener runs in. Only the CHAT panel renders the jsonl
 *  viewer and needs the full store; the tools panels derive plan/todos from a
 *  tiny projected slice; the customize panels need none of the session stream.
 *  Gating here is what stopped every panel from holding its own ~1GB copy of
 *  the conversation (the OOM/freeze root — see jsonl-project.ts). */
export type WebviewRole = 'chat' | 'tools' | 'customize'


// МОДУЛЬНЫЙ уровень, не тело effect: ре-подписка на реконнекте (deps
// reconnectNonce) пересоздавала эти структуры — hook-driven таб снова
// отдавался OSC-эвристике, и Stop мог флипнуться в Send посреди хода сразу
// после реконнекта (аудит #70 C7). Extension-сторона свой Set переживает
// реконнект — теперь симметрично.
const hookDrivenTabs = new Set<string>()
const stuckIdleTimers = new Map<string, ReturnType<typeof setTimeout>>()
// Глобальный дебаунс реконнект-реплея (см. C4 ниже): нонс бампается по разу
// на каждое переподключившееся соединение, а реплей нужен один.
let lastReconnectReplayAt = 0
const RECONNECT_REPLAY_DEBOUNCE_MS = 2000
// Post-compaction refill watchdog: first check after 2.5s, then 5s and 10s.
const POST_COMPACTION_REPLAY_DELAY_MS = 2500
const POST_COMPACTION_REPLAY_ATTEMPTS = 3
function cancelStuckIdle(tabId: string): void {
  const t = stuckIdleTimers.get(tabId)
  if (t) { clearTimeout(t); stuckIdleTimers.delete(tabId) }
}
/** The activity source belongs to the process: a new one (restart, engine
 *  switch, exit) or a closed tab starts on the terminal title until its own
 *  hooks, if it has any, announce themselves. */
function forgetActivitySource(tabId: string): void {
  hookDrivenTabs.delete(tabId)
  cancelStuckIdle(tabId)
}

export function useBridgeListeners(
  bridge: KaminBridgeApi,
  promptDebounceTimers: { current: Map<string, ReturnType<typeof setTimeout>> },
  vscodeAvailable: { value: boolean },
  role: WebviewRole = 'chat',
  // Whether THIS panel is a consumer of agent-tile / agent-tree data. The live
  // renderer is the Agents tool section (AgentTilesRow); the chat panel keeps it
  // too for its sidebar agent tree (and the legacy full-app tile row, if revived)
  // — but bounded. console, plan, todos and customize consume NONE of it, so they
  // must never accumulate subagent transcripts or the agent tree: that was ~2/3
  // of the OOM (console + plan each held a full, growing copy they never showed).
  // Defaults to the chat panel.
  agentData: boolean = role === 'chat',
): void {
  const reconnectSnapshotRequests = useRef(new ConnectionSnapshotRequestGate())

    // Replay generation per tab (BR-26): the value handed to publishAgentReplay.
  const replayGeneration = new Map<string, number>()
  useEffect(() => {
    let disposed = false
    let nextReplayEpoch = 0
    const replayEpochs = new Map<string, number>()
    const replayCompletions = new Map<string, ReturnType<typeof setTimeout>>()
    const cancelReplayCompletion = (tabId: string): void => {
      const timer = replayCompletions.get(tabId)
      if (timer !== undefined) clearTimeout(timer)
      replayCompletions.delete(tabId)
    }
    let reconnectSnapshotRequest: number | undefined
    // hookDrivenTabs / stuckIdleTimers живут на уровне модуля (см. выше):
    // Set табов с детерминированными lifecycle-хуками CLI (OSC-эвристика для
    // них лишь косметика) и дебаунс-страховка от потерянного Stop-хука.

    // VS Code availability
    bridge.isVscodeAvailable().then(available => {
      vscodeAvailable.value = available
    })

    // Seed the composer's "attach file" context with the host editor's CURRENT
    // selection (live updates arrive via onEditorSelection below; this covers
    // the window before the first change fires + after a reconnect-reload).
    void seedEditorSelection(() => bridge.getEditorSelection())

    // Tab lifecycle
    const unsubTabCreated = bridge.onTabCreated((tab: TabInfo) => {
      if (!tabs.value.find(t => t.id === tab.id)) {
        const decorated = { ...reconcileCreatedTab(tab), pinned: pinnedTabs.value.has(tab.id) }
        tabs.value = [...tabs.value, decorated]
        scheduleSaveTabsState()
      }
      // If this tab resumes a pinned conversation that had gone cold, reclaim
      // the ghost entry: carry pin + top-strip slot onto the new tab id.
      reclaimGhostIfMatch(tab)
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
      forgetCompaction(tabId)
      // Release the closed session's memory — this was the cumulative leak that
      // walked the shared WebView2 renderer toward OOM: closing a huge tab kept
      // its full ~100MB entries graph (+ window.__jsonlEntries ref + agent tree)
      // reachable forever. Only the SESSION that was closed is dropped.
      forgetJsonlTab(tabId)
      tabScrollMemory.delete(tabId)
      settleSegmentNav(tabId)
      clearAgentTabState(tabId)
      cancelReplayCompletion(tabId)
      replayEpochs.delete(tabId)
      abandonAgentReplay(tabId)
      replayGeneration.delete(tabId)
      forgetTabRecency(tabId)
      resetToolUsage(tabId)
      // Closing the tab cancels its questions (the host drops their pending
      // answers); nothing else is touched (аудит #70 C11).
      forgetTabQuestions(tabId)
      // If a pinned tab was closed, keep the pin alive as a ghost so the chip
      // stays in the top strip and the user can click to resume the session.
      if (closedTab && pinnedTabs.value.has(tabId)) {
        ghostifyClosedPinned(closedTab)
        const next = new Set(pinnedTabs.value)
        next.delete(tabId)
        pinnedTabs.value = next
      }
      scheduleSaveTabsState()
      if (sessionTree.value) {
        sessionTree.value = sessionTree.value.filter(n => n.id !== tabId)
      }
      // If closed tab was active, switch to another or show welcome
      if (activeTabId.value === tabId) {
        if (remaining.length > 0) {
          switchTabLocal(remaining[remaining.length - 1].id)
        } else {
          switchTabLocal(null)
          sidebarMode.value = 'sessions'
        }
      }
    }

    const unsubTabClosed = bridge.onTabClosed((tabId: string) => {
      const closedTab = tabs.value.find(t => t.id === tabId)
      const remaining = tabs.value.filter(t => t.id !== tabId)
      tabs.value = remaining
      releaseTab(tabId, closedTab, remaining)
    })

    const unsubTabSwitched = bridge.onTabSwitched((tabId: string | null, seq?: number, generation?: number) => {
      // Reject a switch the user has already moved past (see applyTabSwitch).
      // A stale one must not touch recency or trigger an eviction sweep either.
      if (!applyTabSwitch(tabId, seq, generation)) return
      if (tabId === null) return // the host has no tab: nothing to reveal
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
    })

    const unsubTabListChanged = bridge.onTabListChanged((newTabs: TabInfo[]) => {
      const pinSet = pinnedTabs.value
      const reconciled = reconcileTabSnapshot(newTabs)
      const held = new Set(reconciled.map(t => t.id))
      const dropped = tabs.value.filter(t => !held.has(t.id))
      tabs.value = reconciled.map(t => ({ ...t, pinned: pinSet.has(t.id) }))
      for (const gone of dropped) releaseTab(gone.id, gone, tabs.value)
      tabPromptReady.value = reconcilePromptReadiness(tabPromptReady.value, reconciled)
      // Sync model/effort for active tab
      const tid = activeTabId.value
      if (tid) {
        const active = newTabs.find(t => t.id === tid)
        if (active?.model) {
          // Signals for model/effort are managed in InputControls dropdowns
        }
      }
    })

    // Connection state
    const unsubConnectionState = bridge.onConnectionStateChange((tabId: string, state) => {
      // Писать tabs ТОЛЬКО при фактическом изменении: безусловная замена
      // массива ререндерила всех подписчиков широкого сигнала (все баблы
      // ленты) на каждый флап соединения (аудит #70 D3).
      const applied = applyConnectionEvent(tabs.value, tabId, state)
      tabs.value = applied.tabs
      // A replay ends with the connection sending it: the published tree stays,
      // the staged batches go, and the next connection replays again.
      if (applied.accepted && (state.status === 'disconnected' || state.status === 'error')) {
        const generation = replayGeneration.get(tabId)
        if (generation !== undefined) {
          abandonAgentReplay(tabId, generation)
          replayGeneration.delete(tabId)
        }
      }
      // A stale state must not execute the promptReady side effect after its
      // tab update was rejected by revision/authority ordering.
      if (!applied.accepted) return

      // Once the tab reaches "connected", assume the CLI prompt is ready by
      // default. Otherwise we sit in isBusy until the ❯ glyph is spotted or
      // an OSC-based idle signal arrives, which can take ~30s on cold-start
      // and leaves the Stop button stuck in place.
      tabPromptReady.value = reconcilePromptReadiness(tabPromptReady.value, [{ id: tabId, status: state.status }])
    })

    // The server holds a chat's CLI until its console output is drawn: this
    // view reports what its consoles parsed, and stops counting while hidden.
    setTerminalDrawnReporter((tabId, mark) => bridge.reportTerminalDrawn?.(tabId, mark))
    const page = typeof document === 'undefined' ? undefined : document
    const onVisibility = () => setTerminalDocumentHidden(page?.visibilityState === 'hidden')
    onVisibility()
    page?.addEventListener('visibilitychange', onVisibility)
    // Batch PTY writes while ensuring hidden documents also advance the parser.
    const unsubOutput = bridge.onOutput((tabId: string, data: string, mark?: number) => {
      const entry = terminalRegistry.get(tabId)
      if (entry) {
        if (entry.needsClear) {
          // A new PTY owns both buffers and input modes; discard the previous
          // parser state too (including a split sequence from the old process).
          entry.terminal.reset()
          entry.needsClear = false
          cancelTerminalOutput(entry)
        }
        queueTerminalOutput(tabId, entry, data, typeof mark === 'number' ? mark : undefined)
      } else if (consolesHosted()) {
        // No live terminal for this tab here: its output waits for the console.
        holdColdOutput(tabId, data, typeof mark === 'number' ? mark : undefined)
      }
      // Detect CLI prompt readiness (debounced, per-tab lastSendAt).
      // Skip entirely once the tab is hook-driven: the Stop hook owns
      // promptReady, and a prompt glyph appearing inside assistant output would
      // otherwise flip Stop→Send mid-turn (the classic false-positive race).
      if (hookDrivenTabs.has(tabId)) return
      const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]|\x1b\][^\x07]*\x07/g
      const stripped = data.replace(ANSI_RE, '')
      if (stripped.includes('\u276F')) {
        const tabLastSend = lastSendAt.value.get(tabId) ?? 0
        if (Date.now() - tabLastSend < 2000) return
        // Clear previous debounce for this tab
        const prev = promptDebounceTimers.current.get(tabId)
        if (prev) clearTimeout(prev)
        promptDebounceTimers.current.set(tabId, setTimeout(() => {
          promptDebounceTimers.current.delete(tabId)
          const next = new Map(tabPromptReady.value)
          next.set(tabId, true)
          tabPromptReady.value = next
          // CLI now owns the queue — it dispatches queued prompts itself when idle.
        }, 500))
      }
    })

    // PTY exit
    const unsubExit = bridge.onExit((tabId: string, code: number) => {
      forgetActivitySource(tabId)
      const entry = terminalRegistry.get(tabId)
      if (entry) {
        entry.terminal.writeln('')
        entry.terminal.writeln(`\x1b[33mSession exited with code ${code}\x1b[0m`)
        entry.terminal.writeln(`\x1b[90mReconnecting...\x1b[0m`)
        entry.needsClear = true
      } else if (consolesHosted()) {
        restartColdOutput(tabId, `\r\n\x1b[33mSession exited with code ${code}\x1b[0m\r\n\x1b[90mReconnecting...\x1b[0m\r\n`)
      }
      const next = new Map(tabPromptReady.value)
      next.set(tabId, false)
      tabPromptReady.value = next
    })

    // Session restarted (effort/model change) — reflect new model/effort on
    // the tab so dropdowns show the session's actual settings.
    const unsubSessionRestarted = bridge.onSessionRestarted((tabId: string, data) => {
      const entry = terminalRegistry.get(tabId)
      // Горячая смена модели PTY не перезапускает: чистка выбрасывала живую
      // прокрутку консоли ни за что (INC-2026-0053). Отсутствие признака —
      // отправитель старого образца, то есть настоящий перезапуск.
      if (entry && data?.inPlace !== true) entry.needsClear = true
      else if (!entry && data?.inPlace !== true && consolesHosted()) restartColdOutput(tabId)
      if (data?.inPlace !== true) forgetActivitySource(tabId)
      // The main agent is signed out: this chat opened on the other engine.
      // Every panel hears this; only the chat panel tells the user once.
      if (data?.engineNotice && role === 'chat') showToast({ type: 'info', title: 'Agent', message: data.engineNotice, engine: data.engine })
      if (data && (data.effort || data.model || data.engine)) {
        const cur = tabs.value.find(t => t.id === tabId)
        const nextEffort = data.effort ?? cur?.effort
        const nextModel = data.model ?? cur?.model
        const nextEngine = data.engine ?? cur?.engine
        // An engine switch: receipts follow the new engine's own announcement.
        if (cur && data.engine && (cur.engine ?? LEGACY_ENGINE) !== data.engine) {
          forgetModCapability(tabId)
          dropQueueOnEngineSwitch(tabId)
        }
        // The previous agent's plan windows and auto-compact point are not
        // this agent's: the status row starts empty for the new one.
        if (data.engine) forgetOtherEngineUsage(tabId, data.engine)
        if (cur && (cur.effort !== nextEffort || cur.model !== nextModel || cur.engine !== nextEngine)) {
          tabs.value = tabs.value.map(t => t.id === tabId ? { ...t, effort: nextEffort, model: nextModel, engine: nextEngine } : t)
        }
      }
    })

    // Agent engines: the registry and main agent, each engine's list, the
    // sign-in gate of a refused chat (its engine is the tab's).
    const unsubAgentPreferences = bridge.onAgentPreferences?.((_tabId: string, data) => receiveAgentPreferences(data)) ?? (() => {})
    const unsubEngineModels = bridge.onEngineModels?.((_tabId: string, data) => receiveEngineModels(data)) ?? (() => {})
    // A server older than engine:models answers the selector by codex:models.
    const unsubLegacyModels = bridge.onCodexModels?.((_tabId: string, data) => receiveLegacyModels(data)) ?? (() => {})
    const unsubCodexAuth = bridge.onCodexAuth?.((tabId: string, data) =>
      receiveEngineAccount(tabs.peek().find(tab => tab.id === tabId)?.engine, data)) ?? (() => {})

    // Manual Reconnect — the server ended the old session and `--resume`s a
    // fresh PTY, so the console must drop the dead session's screen (deferred
    // wipe on the resumed session's first output + snapshot drop). Broadcast to
    // every iframe: the console terminal lives in the Console tool's iframe, a
    // DIFFERENT JS context from the chat where the Reconnect button lives, so an
    // in-webview call would never reach it (see resetConsoleForReconnect).
    const unsubConsoleReset = bridge.onConsoleReset((tabId: string) => {
      resetConsoleForReconnect(tabId)
    })

    // JSONL events — update global store + agent tree. Store growth is gated by
    // role: chat keeps everything (it renders the viewer); tools keeps only the
    // plan/todo-relevant slice (activePlan/activeTodos read nothing else); the
    // agent tree is built from the batch, not the store, so it runs regardless;
    // customize needs none of this. Without the gate every panel accumulated the
    // full ~1GB store — three panels at 1.17GB each in the freeze report.
    const unsubJsonlEntries = role === 'customize' ? (() => {}) : bridge.onJsonlEntries((tabId: string, entries: any[]) => {
      const toStore = role === 'tools' ? projectPlanTodoEntries(entries as any) : (entries as any)
      appendJsonlEntries(tabId, toStore)
      noteSubmissionRows(tabId, toStore)
      noteCompactionRows(tabId, entries)
      // Счётчики панели Tools: из ПОЛНОГО батча (не среза), записей не хранит —
      // только имя→count с дедупом по id tool_use.
      recordToolUsage(tabId, entries)
      // Keeps a background tab that's mid-response at the top of the recency
      // order, so memory eviction takes the genuinely idle ones first.
      touchTab(tabId)
      // Agent-tree parsing only where the tree/tiles actually render (chat +
      // Agents section). On console/plan/todos it built a tree nobody shows —
      // pure waste, and it walked `entries` (the FULL batch, not the slim slice).
      if (agentData) {
        // Mid-replay batches are STAGED and published as one snapshot on
        // replayComplete (BR-26): the panel keeps its last consistent tree
        // instead of flashing empty → partial → rebuilt.
        if (stageAgentEntries(tabId, entries)) return
        const agentChanged = parseAgentEntries(tabId, entries)
        if (agentChanged && sessionTree.value) {
          sessionTree.value = mergeAgentTree(sessionTree.value)
          scheduleCleanup(tabId)
        }
      }
    })

    // Live streaming only feeds the chat viewer's in-flight bubble — it writes
    // into the jsonl store via applyStreaming*. The tools/customize panels don't
    // render it and plan/todos read only finalized TaskCreate/TodoWrite, so gate
    // it to chat and keep their stores from filling with streaming deltas.
    const streamingOn = role === 'chat'
    // MITM proxy live streaming entry — replace-by-message-id, no batching.
    const unsubStreamingEntry = streamingOn ? bridge.onStreamingEntry?.((tabId: string, entry: any) => {
      applyStreamingEntry(tabId, entry)
    }) : undefined

    // Incremental text/thinking append between boundary snapshots (protocol>=1).
    const unsubStreamingDelta = streamingOn ? bridge.onStreamingDelta?.((tabId: string, d: any) => {
      applyStreamingDelta(tabId, d)
    }) : undefined

    // Rate-limit / overload from the proxy — the CLI retries silently, so
    // surface it as a transient toast instead of letting the chat just stall.
    const streamStatusAt = new Map<number, number>()
    const unsubStreamingStatus = streamingOn ? bridge.onStreamingStatus?.((_tabId: string, info) => {
      // Debounce: a burst of retries on the same code shouldn't spam toasts.
      const now = Date.now()
      if (now - (streamStatusAt.get(info.code) ?? 0) < 8000) return
      streamStatusAt.set(info.code, now)
      const secs = info.retryAfterMs ? Math.ceil(info.retryAfterMs / 1000) : null
      showToast({
        type: 'info',
        title: info.code === 429 ? 'Rate limited' : `Anthropic busy (${info.code})`,
        message: `Claude is retrying${secs ? ` in ~${secs}s` : ''}…`,
        duration: 6000,
      })
    }) : undefined

    const unsubJsonlStatus = bridge.onJsonlStatus((tabId: string, status: any) => {
      if (disposed) return
      // The host normalizes legacy replay starts to false. An absent flag is
      // metadata (live compact index/progress), not another replay generation.
      if (status.status === 'watching' && status.replayComplete === false) {
        cancelReplayCompletion(tabId)
        replayEpochs.set(tabId, ++nextReplayEpoch)
        tabJsonlLive.value = new Set([...tabJsonlLive.value].filter(id => id !== tabId))
        // Open a replay generation: the published tree stays as it is until
        // this generation completes; a newer replay supersedes it.
        if (agentData) replayGeneration.set(tabId, beginAgentReplay(tabId))
        // Реплей начнётся с нуля — счётчики тулов тоже (дедуп по id их
        // восстановит без задвоения).
        resetToolUsage(tabId)
      }
      if (status.replayComplete && !tabJsonlLive.value.has(tabId)) {
        // Own every completion side effect, including non-agent panels' flags.
        // A new replay, tab close or listener cleanup invalidates this epoch.
        if (!replayEpochs.has(tabId)) replayEpochs.set(tabId, ++nextReplayEpoch)
        const epoch = replayEpochs.get(tabId)
        const generation = replayGeneration.get(tabId)
        cancelReplayCompletion(tabId)
        replayCompletions.set(tabId, setTimeout(() => {
          if (disposed || replayEpochs.get(tabId) !== epoch || tabJsonlLive.value.has(tabId)) return
          replayCompletions.delete(tabId)
          if (agentData && generation !== undefined) {
            if (!publishAgentReplay(tabId, generation)) return
            replayGeneration.delete(tabId)
            if (sessionTree.value) sessionTree.value = mergeAgentTree(sessionTree.value)
          }
          setReplayProgress(tabId, null)
          if (role !== 'customize') bridge.requestBoundaries?.(tabId)
          tabJsonlLive.value = new Set([...tabJsonlLive.value, tabId])
          const changed = markAllAgentsExited(tabId)
          if (changed && sessionTree.value) sessionTree.value = mergeAgentTree(sessionTree.value)
        }, 50))
      }
      if (status.compacted) {
        // A compaction switched the CLI to a new transcript file; the entries we
        // hold are from the old file (different `_ord` space, so they'd coexist
        // with the new ones instead of being replaced) — drop them and let the
        // server's post-switch replay repaint the new file.
        clearJsonlEntries(tabId)
        // The transcript file switched — the old boundary index + any archived
        // view are stale; drop them (a fresh index arrives at the next replay).
        setArchivedView(tabId, null)
        dropSegmentIndex(tabId)
        const nextLive = new Set(tabJsonlLive.value)
        nextLive.delete(tabId)
        tabJsonlLive.value = nextLive
        // …but that server replay (`readInitialContent`) aborts at its next
        // `await` if `replayGen` bumps — a concurrent reconnect `replayAll()` or
        // the NEXT compaction does exactly that. On a heavily-compacting session
        // (50+ compactions + socket flaps) the replay can die mid-flight, leaving
        // the chat PERMANENTLY EMPTY ("worked for a while, then everything
        // vanished"). Watchdog: if entries haven't repopulated shortly, actively
        // re-request the replay, targeting this tab (compactions fire on the
        // session in use, and an untargeted replay re-pushes every open one).
        // "Landed" means the conversation came back, not that the store is
        // non-empty: the live tail writes bookkeeping rows within seconds of the
        // switch, and those used to cancel the re-request (see tabOwesHistory).
        // A few spaced attempts, because the re-requested replay can be
        // superseded too.
        if (tabId === activeTabId.value) {
          const check = (attempt: number): void => {
            setTimeout(() => {
              if (disposed || tabId !== activeTabId.value) return
              if (!tabOwesHistory(tabId)) return // conversation is back, or the refill completed
              if (tabJsonlLive.value.has(tabId)) return // replay completed empty-but-live (genuinely empty)
              try { bridge.requestJsonlReplay(tabId) } catch (err) {
                console.warn('[bridge] post-compaction replay watchdog failed', err)
              }
              if (attempt < POST_COMPACTION_REPLAY_ATTEMPTS) check(attempt + 1)
            }, POST_COMPACTION_REPLAY_DELAY_MS * 2 ** (attempt - 1))
          }
          check(1)
        }
      }
    })

    // Full compact-segment index (all segments incl. out-of-window + record
    // counts) from the mirror — the strip renders it so every compact is visible.
    const unsubBoundaries = role === 'customize' ? (() => {}) : bridge.onBoundaries?.((tabId: string, p: SegmentIndex) => {
      setSegmentIndex(tabId, { boundaries: p.boundaries ?? [], counts: p.counts ?? [] })
    }) ?? (() => {})

    // One archived compact segment loaded from the mirror → REPLACE the window
    // with it. The pill click already set the archived-view gate + ts pin, so
    // live entries are held off and the view resolves to this segment.
    const unsubSegmentPage = role === 'customize' ? (() => {}) : bridge.onSegmentPage?.((tabId: string, p: { records: any[]; fromTs?: string }) => {
      if (archivedViewTs(tabId) !== p.fromTs) return
      // The answer to the pending transition (signals/segment-nav).
      settleSegmentNav(tabId, p.fromTs)
      // An empty segment (all-system rows, or ts-less) must NOT leave the tab
      // stuck in archived mode with live updates gated off and the old window
      // still showing — revert to Current instead of silently no-op'ing.
      if (!p?.records || p.records.length === 0) {
        setArchivedView(tabId, null)
        return
      }
      replaceWindowWithSegment(tabId, p.records)
    }) ?? (() => {})

    // Subagent transcripts feed the agent tiles, which render ONLY in the chat
    // panel (AppMainContent) and the Agents tool section. console/plan/todos and
    // customize show no agent UI — gate on `agentData` so they never accumulate
    // this (the OOM: they each held a full, growing copy they never displayed).
    const unsubSubagentEntries = !agentData ? (() => {}) : bridge.onJsonlSubagentEntries((tabId: string, agentName: string, entries: any[], agentId?: string) => {
      const tid = activeTabId.value
      if (tabId !== tid) return
      ingestAgentEntries(tabId, agentName, entries, agentId)
      // Пульс жизни для staleness-прунера: рабочий агент пишет в свой JSONL,
      // даже если не шлёт teammate-message — без touch его running ложно
      // протухал бы через STALE_RUNNING_MS.
      touchAgentAlive(tabId, agentName)
    })

    // Question and permission cards: one per tab + kind + request id. A
    // second question never evicts the first; a card leaves only on its
    // recipient's receipt (answered, cancelled or unknown there).
    const unsubElicitation = bridge.onElicitationRequest((tabId: string, req: ElicitationRequest) =>
      showQuestion(tabId, 'elicitation', req.requestId, { tabId, request: req }))
    const unsubElicitationResolved = bridge.onElicitationResolved?.((tabId, data) =>
      settleQuestion(tabId, data.requestId, 'elicitation')) ?? (() => {})
    const unsubPermission = bridge.onPermissionRequest((tabId: string, req: PermissionRequest) =>
      showQuestion(tabId, 'permission', req.requestId, { tabId, request: req }))
    const unsubPermissionResolved = bridge.onPermissionResolved((tabId, data) =>
      settleQuestion(tabId, data.requestId, 'permission'))
    const unsubAskUser = bridge.onAskUserQuestion((tabId: string, data) =>
      showQuestion(tabId, 'askUser', data.requestId, { tabId, data }))
    const unsubAskUserResolved = bridge.onAskUserResolved?.((tabId, data) =>
      settleQuestion(tabId ?? undefined, data.requestId, 'askUser')) ?? (() => {})
    // The answer never reached its chat: that card can be answered again.
    const unsubQuestionUndelivered = bridge.onQuestionUndelivered?.((tabId, data) => {
      if (data.kind !== 'askUser' && data.kind !== 'elicitation') return
      if (reopenQuestion(tabId, data.kind, data.requestId))
        showToast({ type: 'error', title: 'Answer not delivered', message: data.reason })
    }) ?? (() => {})

    // Session tree
    const unsubTreeUpdate = bridge.onTreeUpdate((tree: TreeNode[]) => {
      sessionTree.value = tree
    })

    const unsubSessionTitle = bridge.onSessionTitle((tabId: string, title: string) => {
      // Только при фактической смене (см. D3 выше): title ретранслируется
      // и без изменений.
      const cur = tabs.value.find(t => t.id === tabId)
      if (!cur || cur.sessionTitle === title) return
      tabs.value = tabs.value.map(t =>
        t.id === tabId ? { ...t, sessionTitle: title } : t
      )
    })

    // Live 5h / 7d limits + context fill from the CLI status line.
    const unsubSessionUsage = bridge.onSessionUsage((tabId: string, usage) => {
      setTabUsage(tabId, usage)
    })

    // The chat's composer takes back refused drafts, also those refused while
    // this view was reloading (claimed once the tabs are known).
    const refusalRestores = role === 'chat' ? installRefusalRestores(bridge) : undefined
    if (refusalRestores)
      bridge.listTabs().then(
        (list) => { if (!disposed) refusalRestores.claimPending(list.map((tab) => tab.id)) },
        () => {},
      )
    const unsubRestoresOnTabs = refusalRestores
      ? bridge.onTabListChanged((list: TabInfo[]) => refusalRestores.claimPending(list.map((tab) => tab.id)))
      : () => {}
    const unsubSubmission = bridge.onSubmission((tabId, data) => {
      if (data.rejected && !tabs.peek().some(tab => tab.id === tabId)) return
      const shown = data.id ? submissions.peek().get(tabId)?.find(item => item.id === data.id) : undefined
      receiveSubmission(tabId, data)
      if (shouldToastDelivery(data, shown)) showToast({ type: 'info', title: 'Message delivery', message: data.warning })
      if (shouldToastNotice(data, shown)) showToast({ type: 'info', title: 'Command', message: data.notice })
    })

    const unsubSessionActivity = bridge.onSessionActivity((tabId: string, data) => {
      const d = data as {
        rawTitle?: string; isWorking?: boolean
        hookDriven?: boolean; promptReady?: boolean; waiting?: boolean
        hibernation?: 'asleep' | 'waking' | 'awake'
      }
      // Any frame from a live CLI means it is awake again.
      setTabHibernation(tabId, d.hibernation === 'asleep' || d.hibernation === 'waking' ? d.hibernation : null)

      // Deterministic path — the CLI's own lifecycle hooks (UserPromptSubmit /
      // Stop / SessionStart / Notification). These beat the OSC-spinner + prompt-
      // glyph heuristics: set exactly the fields the event carried and mark the
      // tab hook-driven so the flappy fallback paths below stop fighting it.
      if (d.hookDriven) {
        hookDrivenTabs.add(tabId)
        // A real working assertion voids any pending stuck-idle clear.
        if (d.isWorking === true) cancelStuckIdle(tabId)
        if (typeof d.isWorking === 'boolean' || typeof d.rawTitle === 'string') {
          const prev = tabActivity.value.get(tabId) ?? { rawTitle: '', isWorking: false }
          const na = new Map(tabActivity.value)
          na.set(tabId, {
            rawTitle: typeof d.rawTitle === 'string' ? d.rawTitle : prev.rawTitle,
            isWorking: typeof d.isWorking === 'boolean' ? d.isWorking : prev.isWorking,
          })
          tabActivity.value = na
        }
        if (typeof d.promptReady === 'boolean') {
          if (d.promptReady) markOpen(tabId, 'prompt-ready')
          const nr = new Map(tabPromptReady.value); nr.set(tabId, d.promptReady); tabPromptReady.value = nr
        }
        if (typeof d.waiting === 'boolean') {
          const nw = new Map(tabWaiting.value); nw.set(tabId, d.waiting); tabWaiting.value = nw
        }
        return
      }

      // OSC fallback — once a tab is hook-driven, only refresh the cosmetic
      // spinner text; never let flappy OSC working/promptReady override the hook.
      if (hookDrivenTabs.has(tabId)) {
        const prev = tabActivity.value.get(tabId)
        if (prev && typeof d.rawTitle === 'string' && d.rawTitle !== prev.rawTitle) {
          const na = new Map(tabActivity.value)
          na.set(tabId, { ...prev, rawTitle: d.rawTitle })
          tabActivity.value = na
        }
        // Stuck-working recovery (see stuckIdleTimers). OSC only ever reports
        // isWorking:false on a genuine idle glyph (✳/›), never mid-stream, so a
        // false while the hook state is still "working" means the Stop hook was
        // lost. Confirm the idle holds ~1.5s, then clear — a live spinner glyph
        // (isWorking:true) in that window cancels it.
        if (d.isWorking === true) cancelStuckIdle(tabId)
        else if (d.isWorking === false && prev?.isWorking && !stuckIdleTimers.has(tabId)) {
          const tabLastSend = lastSendAt.value.get(tabId) ?? 0
          if (Date.now() - tabLastSend < 500) return  // fresh-send echo, not idle
          stuckIdleTimers.set(tabId, setTimeout(() => {
            stuckIdleTimers.delete(tabId)
            const cur = tabActivity.value.get(tabId)
            if (!cur?.isWorking) return
            const na = new Map(tabActivity.value)
            na.set(tabId, { ...cur, isWorking: false })
            tabActivity.value = na
            const nr = new Map(tabPromptReady.value); nr.set(tabId, true); tabPromptReady.value = nr
          }, 1500))
        }
        return
      }

      const next = new Map(tabActivity.value)
      next.set(tabId, { rawTitle: d.rawTitle ?? '', isWorking: !!d.isWorking })
      tabActivity.value = next

      // CLI went idle (OSC spinner dropped) — promptReady is a more reliable
      // source of truth than the \u276F debounce, which misses on chunk
      // splits and leaves the Stop button stuck.
      if (!d.isWorking) {
        const tabLastSend = lastSendAt.value.get(tabId) ?? 0
        if (Date.now() - tabLastSend < 500) return  // guard against echo of a fresh send
        const prev = promptDebounceTimers.current.get(tabId)
        if (prev) clearTimeout(prev)
        const nextReady = new Map(tabPromptReady.value)
        nextReady.set(tabId, true)
        tabPromptReady.value = nextReady
      }
    })

    const unsubMcpActivity = bridge.onMcpActivity((tabId: string, call) => {
      if (call.status !== 'failed' && call.status !== 'denied') return
      const result = call.result as { content?: Array<{ text?: string }> } | string | undefined
      const reason = typeof result === 'string'
        ? result
        : result?.content?.map(part => part.text).filter(Boolean).join('\n')
      const source = tabs.value.find(tab => tab.id === tabId)
      showToast({ type: 'error', title: `${call.toolName} — ${source?.sessionTitle || source?.label || 'Closed session'} [${tabId}]`,
        message: reason || 'Tool execution failed', duration: 0 })
    })

    // MCP servers
    const unsubMcpServersChanged = bridge.onMcpServersChanged((servers) => {
      mcpServers.value = servers
    })

    const unsubMcpLoading = bridge.onMcpLoading(() => {
      mcpLoading.value = true
      markOpen(activeTabId.value, 'mcp-loading')
    })

    const unsubMcpReady = bridge.onMcpReady(() => {
      mcpLoading.value = false
      markOpen(activeTabId.value, 'mcp-ready')
    })

    // Fallback: query MCP status in case mcp:ready fired before renderer loaded.
    // The channel is not implemented on the kamin host (resolves null) — treat
    // anything but an explicit `false` as ready, otherwise `!null` locked the
    // input bar in "queue" mode forever.
    bridge.getMcpStatus().then((ready: boolean | null) => {
      mcpLoading.value = ready === false
    }).catch(() => { mcpLoading.value = false })

    // Config ready — no-op. First-run UX is handled by NoTokenGateModal, not
    // by auto-navigation. Jumping into Settings on every config-ready signal
    // kicked the user out of the chat view.
    const unsubConfigReady = bridge.onConfigReady((_hasConfig: boolean) => { /* intentionally blank */ })

    // CWD changed -- main process handles new tab creation
    const unsubCwdChanged = bridge.onCwdChanged((_cwd: string) => {
      // noop
    })

    // Mini-window toast route: user clicked "Open" → main focused this window
    // and sent us the target tab. Activate it so the user lands on the right
    // widget/terminal without hunting for it.
    const unsubToastRoute = bridge.onToastRoute(({ tabId }) => {
      if (!tabId) return
      if (tabs.value.find(t => t.id === tabId)) {
        switchTabLocal(tabId)
        bridge.switchTab(tabId)
      }
    })

    // KaminIDE's host Monaco editor active file + selection → drives the
    // composer's "attach file" toggle (editor-context appended on send).
    const unsubEditorSel = bridge.onEditorSelection(applyEditorSelection)

    // Клик в панели Tools (другой iframe) → чат раскрывает применения тула.
    // toolusage-open теперь потребляет сама панель Tools (инлайн-просмотр);
    // чату подписка не нужна.

    // On a mid-session reconnect (reconnectNonce bumped by bridge-shim) this
    // effect re-ran and re-subscribed all handlers above with a fresh transport
    // registration. Re-pull the backlog so any entries that arrived while the
    // socket was down are recovered (mount-time replay is handled by ChatRoot/
    // useInit — this covers only the reconnect case). peek() so we don't add a
    // spurious extra dependency.
    // АДРЕСНО (активный таб) + глобальный дебаунс: реплей БЕЗ tabId гнал ВСЕ
    // табы во все панели, а рестарт сервера с тёплым пулом бампал нонс по
    // разу на соединение — до 5 циклов × панели × табы × тысячи записей,
    // мини-«reload storm» (аудит #70 C4). Пропущенные фоновые табы догонят
    // при переключении (lazy attach + watchdog).
    const browserWorkspace = !!vscodeApi.onHostMessage
    let shownRecovery = ''
    const unsubWorkspaceSnapshot = vscodeApi.onHostMessage?.((frame: unknown) => {
      const event = frame as { kind?: string; channel?: string; args?: unknown[] } | null
      if (event?.kind !== 'event' || event.channel !== 'workspace:snapshot-start') return
      const active = event.args?.[1]
      const recovery = event.args?.[2] as { skipped: number; reasons: Record<string, number>; notices: string[] } | undefined
      if (recovery && (recovery.skipped > 0 || recovery.notices?.length)) {
        const message = [
          ...(recovery.skipped > 0 ? [`${recovery.skipped} tabs were not restored.`,
            ...Object.entries(recovery.reasons).map(([reason, count]) => `${count}: ${reason}`)] : []),
          ...recovery.notices,
        ].join('\n')
        if (message !== shownRecovery) {
          shownRecovery = message
          showToast({ type: 'error', title: 'Workspace session recovery', message, duration: 0 })
        }
      }
      // A disposable projection is replaced from one authoritative host point.
      // Pending questions answered in another page must disappear as well.
      activeWidgets.value = []
      if (typeof active === 'string') {
        clearJsonlEntries(active)
        activeTabId.value = active
      }
    }) ?? (() => {})
    const unsubWorkspaceQuestion = vscodeApi.onHostMessage?.((frame: unknown) => {
      const event = frame as { kind?: string; channel?: string; args?: unknown[] } | null
      if (event?.kind !== 'event' || event.channel !== 'workspace:question-resolved') return
      const [requestId, tabId, channel] = (event.args ?? []) as [unknown, unknown, unknown]
      if (typeof requestId !== 'string') return
      // An older host names only the id; a current one also names the tab and kind.
      settleQuestion(typeof tabId === 'string' ? tabId : undefined, requestId,
        typeof channel === 'string' ? QUESTION_KINDS[channel] : undefined)
    }) ?? (() => {})
    const unsubWorkspaceFiles = browserWorkspace ? installWorkspaceFilePanel() : () => {}
    if (browserWorkspace) vscodeApi.postMessage({ kind: 'send', channel: 'workspace:sync', args: [] })

    if (!browserWorkspace && reconnectNonce.peek() > 0 && role !== 'customize') {
      const now = Date.now()
      if (now - lastReconnectReplayAt > RECONNECT_REPLAY_DEBOUNCE_MS) {
        lastReconnectReplayAt = now
        try {
          const active = activeTabId.peek()
          if (active) bridge.requestJsonlReplay(active)
          else bridge.requestJsonlReplay()
        } catch (err) {
          // Recovery path — surface failures instead of a silent "chat stopped".
          console.warn('[bridge] reconnect replay request failed', err)
        }
      }
    }

    // Re-subscription closes the event gap but cannot replay a state frame that
    // was already missed. Pull one atomic, versioned snapshot after reconnect;
    // reconciliation prevents this async response from rolling newer events
    // back while refreshing every tab, including the active composer state.
    if (reconnectNonce.peek() > 0) {
      reconnectSnapshotRequest = reconnectSnapshotRequests.current.begin()
      const reconnectSnapshotBaseline = new Set(tabs.peek().map(tab => tab.id))
      bridge.listTabs().then((snapshot) => {
        if (!reconnectSnapshotRequests.current.isCurrent(reconnectSnapshotRequest!)) return
        const pinSet = pinnedTabs.peek()
        // Preserve tabs/events created while listTabs was in flight and let the
        // per-tab authority/revision reconciler reject stale connection slices.
        const reconciled = mergeReconnectTabSnapshot(tabs.peek(), snapshot, reconnectSnapshotBaseline)
        tabs.value = reconciled.map(tab => ({ ...tab, pinned: pinSet.has(tab.id) }))
        tabPromptReady.value = reconcilePromptReadiness(tabPromptReady.value, reconciled)
      }).catch((err) => {
        console.warn('[bridge] reconnect state snapshot failed', err)
      })
    }

    return () => {
      disposed = true
      replayCompletions.forEach(clearTimeout)
      replayCompletions.clear()
      replayEpochs.clear()
      for (const [tabId, generation] of replayGeneration) abandonAgentReplay(tabId, generation)
      replayGeneration.clear()
      if (reconnectSnapshotRequest !== undefined) {
        reconnectSnapshotRequests.current.invalidate(reconnectSnapshotRequest)
      }
      unsubEditorSel()
      unsubWorkspaceSnapshot()
      unsubWorkspaceQuestion()
      unsubWorkspaceFiles()
      unsubTabCreated()
      unsubTabClosed()
      unsubTabSwitched()
      unsubTabListChanged()
      unsubRestoresOnTabs()
      refusalRestores?.dispose()
      unsubConnectionState()
      unsubOutput()
      page?.removeEventListener('visibilitychange', onVisibility)
      setTerminalDrawnReporter(null)
      unsubExit()
      unsubSessionRestarted()
      unsubAgentPreferences()
      unsubEngineModels()
      unsubLegacyModels()
      unsubCodexAuth()
      unsubConsoleReset()
      unsubJsonlEntries()
      unsubStreamingEntry?.()
      unsubStreamingDelta?.()
      unsubStreamingStatus?.()
      unsubJsonlStatus()
      unsubBoundaries()
      unsubSegmentPage()
      unsubSubagentEntries()
      unsubElicitation()
      unsubPermission()
      unsubPermissionResolved()
      unsubElicitationResolved()
      unsubAskUserResolved()
      unsubQuestionUndelivered()
      unsubAskUser()
      unsubTreeUpdate()
      unsubSessionTitle()
      unsubSessionUsage()
      unsubSessionActivity()
      unsubSubmission()
      unsubMcpActivity()
      unsubMcpServersChanged()
      unsubMcpLoading()
      unsubMcpReady()
      unsubConfigReady()
      unsubCwdChanged()
      unsubToastRoute()
      stuckIdleTimers.forEach(clearTimeout)
      stuckIdleTimers.clear()
    }
    // Re-run (tear down + re-subscribe) on a mid-session reconnect so stale subs
    // can't wedge the chat — replaces the old full-iframe location.reload().
  }, [reconnectNonce.value])
}
