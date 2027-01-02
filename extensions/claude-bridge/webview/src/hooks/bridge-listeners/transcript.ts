import { noteSubmissionRows } from '../../signals/submissions'
import { askHost } from '../../lib/page-shown'
import { noteCompactionRows } from '../../signals/compaction'
import { activeTabId } from '../../signals/tabs'
import { reconnectNonce } from '../../signals/connection'
import { tabJsonlLive, clearLiveHistory, ingestAgentEntries } from '../../signals/agents'
import { childEntriesArrived, childIndexArrived, parseAgentEntries, markAllAgentsExited, scheduleCleanup } from '../../signals/agent-lifecycle'
import { agentReplays, publishAgentReplay } from '../../signals/agent-replay'
import {
  clearRefillDebt,
  appendJsonlEntries,
  clearJsonlEntries,
  replaceTranscript,
  replaceWindowWithSegment,
  setArchivedView,
  archivedViewTs,
} from '../../signals/jsonl'
import { setSegmentIndex, dropSegmentIndex, segmentIndexByTab, type SegmentIndex } from '../../signals/all-segments'
import { setReplayProgress } from '../../signals/replay-progress'
import { heldForReplacement, noteReplacementStatus } from '../../signals/transcript-replacement'
import { rowsArrived } from '../../signals/jsonl-eviction'
import { settleSegmentNav } from '../../signals/segment-nav'
import { projectTabTasks } from '../../signals/jsonl-project'
import { acceptToolUsage, recordToolUsage, resetToolUsage } from '../../signals/tool-usage'
import type { ToolUsage } from '@kamin/bridge-contracts/tool-usage-index'
import { vscodeApi } from '../../lib/webview-api'
import { timed } from '../../lib/chat-perf'

import { isClosedTab } from '../../signals/tab-connection-reconcile'
import type { JsonlEntryData } from '../../types/jsonl'
import { askUntilRefilled } from './compaction-refill'
import type { ListenerPage } from './page'

// Глобальный дебаунс реконнект-реплея (см. replayAfterReconnect): нонс бампается по разу
// на каждое переподключившееся соединение, а реплей нужен один.
let lastReconnectReplayAt = 0
const RECONNECT_REPLAY_DEBOUNCE_MS = 2000


/** The replays of agent history under way, one per tab. */
export function createReplays() {
  const replayGeneration = new Map<string, number>()
  const replayCompletions = new Map<string, () => void>()

  function dropReplay(tabId: string): void {
    replayCompletions.delete(tabId)
    const generation = replayGeneration.get(tabId)
    if (generation !== undefined) agentReplays.abandon(tabId, generation)
    replayGeneration.delete(tabId)
  }

  return {
    replayCompletions,
    replayGeneration,
    dropReplay,
    dispose: () => {
      replayCompletions.clear()
      for (const [tabId, generation] of replayGeneration) agentReplays.abandon(tabId, generation)
      replayGeneration.clear()
    },
  }
}
export type Replays = ReturnType<typeof createReplays>

/** Takes rows of a chat into the page's store. */
export function storeRows(role: ListenerPage['role'], tabId: string, entries: JsonlEntryData[]): void {
  const rows = role === 'tools' ? projectTabTasks(tabId, entries) : entries
  appendJsonlEntries(tabId, rows)
  noteSubmissionRows(tabId, rows)
}

/** Transcript rows, their replays and segments, and subagents' transcripts. */
export function listenToTranscript(
  { bridge, role, panel, agentData, lists, history }: ListenerPage,
  { replayCompletions, replayGeneration, dropReplay }: Replays,
): () => void {
  let disposed = false
  const tools = panel === 'toolsUsage'
  // Chat renders the transcript. Plan, Todos and Agents observe its projected rows.
  const unsubJsonlEntries = !history ? (() => {}) : bridge.onJsonlEntries((tabId, entries) => timed('chat:ingest', () => {
    if (isClosedTab(tabId)) return
    replayCompletions.get(tabId)?.()
    if (!tools && !heldForReplacement(tabId, entries)) storeRows(role, tabId, entries)
    noteCompactionRows(tabId, entries)
    if (tools) recordToolUsage(tabId, entries)
    // Keeps a background tab that's mid-response at the top of the recency
    // order, so memory eviction takes the genuinely idle ones first.
    rowsArrived(tabId, entries.length)
    // Agent-tree parsing only where the tree/tiles actually render (chat +
    // Agents section). On console/plan/todos it built a tree nobody shows —
    // pure waste, and it walked `entries` (the FULL batch, not the slim slice).
    if (agentData) {
      // Mid-replay batches are STAGED and published as one snapshot on
      // replayComplete (BR-26): the panel keeps its last consistent tree
      // instead of flashing empty → partial → rebuilt.
      if (agentReplays.stage(tabId, entries)) return
      if (parseAgentEntries(tabId, entries)) scheduleCleanup(tabId)
    }
  }))

  const unsubJsonlStatus = !history ? (() => {}) : bridge.onJsonlStatus((tabId, status) => {
    if (disposed || isClosedTab(tabId)) return
    if (status.unknownTab) {
      clearLiveHistory(tabId)
      dropReplay(tabId)
      return
    }
    // The host normalizes legacy replay starts to false. An absent flag is
    // metadata (live compact index/progress), not another replay generation.
    if (status.compacted || (status.status === 'watching' && status.replayComplete === false)) {
      replayCompletions.delete(tabId)
      clearLiveHistory(tabId)
      // Open a replay generation: the published tree stays as it is until
      // this generation completes; a newer replay supersedes it.
      if (agentData) {
        replayGeneration.set(tabId, agentReplays.begin(tabId))
        if (status.earlierAgents) agentReplays.stage(tabId, status.earlierAgents)
      }
      if (tools) resetToolUsage(tabId)
    }
    if (status.replayComplete && !tabJsonlLive.value.has(tabId)) {
      // Both hosts flush replay rows before the marker. Coalesce same-turn
      // resets, but publish before any subsequent live batch, even if hidden.
      const generation = replayGeneration.get(tabId)
      const finish = () => {
        if (replayCompletions.get(tabId) !== finish) return
        replayCompletions.delete(tabId)
        if (disposed || tabJsonlLive.value.has(tabId)) return
        if (agentData && generation !== undefined) {
          if (!publishAgentReplay(tabId, generation)) return
          replayGeneration.delete(tabId)
        }
        setReplayProgress(tabId, null)
        if (role === 'tools') clearRefillDebt(tabId)
        if (agentData || lists || tools) askHost(() => bridge.requestBoundaries?.(tabId))
        tabJsonlLive.value = new Set([...tabJsonlLive.value, tabId])
        markAllAgentsExited(tabId)
      }
      replayCompletions.set(tabId, finish)
      queueMicrotask(finish)
    }
    if (status.compacted) {
      // A compaction switched the CLI to a new transcript file; the entries we
      // hold are from the old file (different `_ord` space, so they'd coexist
      // with the new ones instead of being replaced). They stay on the screen
      // until the server's post-switch replay brings the new file; the tab of
      // another conversation goes empty at once. The old boundary index + any
      // archived view are stale too (a fresh index arrives at the next replay).
      setArchivedView(tabId, null)
      const index = segmentIndexByTab.peek().get(tabId)
      const show = (rows: JsonlEntryData[]): void => {
        if (segmentIndexByTab.peek().get(tabId) === index) dropSegmentIndex(tabId)
        if (rows.length && !tools) storeRows(role, tabId, rows)
      }
      if (status.status === 'searching') {
        clearJsonlEntries(tabId, true)
        show([])
      } else replaceTranscript(tabId, show)
      if (tabId === activeTabId.value) askUntilRefilled(bridge, tabId, () => disposed)
    }
    noteReplacementStatus(tabId, status.replayComplete === true, status.historyId)
  })

  // Compact index for the chat strip; agents and lists older than the page's rows.
  const unsubBoundaries = !agentData && !lists && !tools ? (() => {}) : bridge.onBoundaries?.((tabId: string, p: SegmentIndex & { toolUsage?: ToolUsage[] }) => {
    if (isClosedTab(tabId)) return
    if (tools) {
      // An empty counts array is the host's placeholder while the server indexes.
      if (p.toolUsage || p.counts?.length) acceptToolUsage(tabId, p.toolUsage)
      return
    }
    if (!agentData) { setSegmentIndex(tabId, { boundaries: [], counts: [], lists: p.lists, listsReadTo: p.listsReadTo }); return }
    setSegmentIndex(tabId, { boundaries: p.boundaries ?? [], counts: p.counts ?? [], left: p.left, agentRows: p.agentRows, lists: p.lists, listsReadTo: p.listsReadTo, childAgents: p.childAgents }); if (p.childAgents) childIndexArrived(tabId, p.childAgents, segmentIndexByTab.peek().get(tabId)?.agentRows)
  }) ?? (() => {})

  // One archived compact segment loaded from the mirror → REPLACE the window
  // with it. The pill click already set the archived-view gate + ts pin, so
  // live entries are held off and the view resolves to this segment.
  const unsubSegmentPage = role !== 'chat' ? (() => {}) : bridge.onSegmentPage?.((tabId, p) => {
    if (archivedViewTs(tabId) !== p.fromTs) return
    if (!settleSegmentNav(tabId, p.fromTs, p.toTs)) return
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
  const unsubSubagentEntries = !agentData ? (() => {}) : bridge.onJsonlSubagentEntries((tabId, agentName, entries, agentId) => {
    const tid = activeTabId.value
    if (tabId !== tid || isClosedTab(tabId)) return
    replayCompletions.get(tabId)?.()
    const updated = ingestAgentEntries(tabId, agentName, entries, agentId)
    // Пульс жизни для staleness-прунера: рабочий агент пишет в свой JSONL,
    // даже если не шлёт teammate-message — без touch его running ложно
    // протухал бы через STALE_RUNNING_MS.
    childEntriesArrived(tabId, agentName, entries, agentId, updated)
  })

  return () => {
    disposed = true
    unsubJsonlEntries()
    unsubJsonlStatus()
    unsubBoundaries()
    unsubSegmentPage()
    unsubSubagentEntries()
  }
}

export function replayAfterReconnect({ bridge, role, history }: ListenerPage): void {
  // On a mid-session reconnect (reconnectNonce bumped by bridge-shim) this
  // effect re-ran and re-subscribed all handlers with a fresh transport
  // registration. Re-pull the backlog so any entries that arrived while the
  // socket was down are recovered (mount-time replay is handled by ChatRoot/
  // useInit — this covers only the reconnect case). peek() so we don't add a
  // spurious extra dependency.
  // АДРЕСНО (активный таб) + глобальный дебаунс: реплей БЕЗ tabId гнал ВСЕ
  // табы во все панели, а рестарт сервера с тёплым пулом бампал нонс по
  // разу на соединение — до 5 циклов × панели × табы × тысячи записей,
  // мини-«reload storm». Пропущенные фоновые табы догонят
  // при переключении (lazy attach + watchdog).
  if (!vscodeApi.onHostMessage && reconnectNonce.peek() > 0 && history) {
    const now = Date.now()
    if (now - lastReconnectReplayAt > RECONNECT_REPLAY_DEBOUNCE_MS) {
      lastReconnectReplayAt = now
      try {
        const active = activeTabId.peek()
        if (active) bridge.requestJsonlReplay(active)
        else if (role === 'chat') bridge.requestJsonlReplay()
      } catch (err) {
        // Recovery path — surface failures instead of a silent "chat stopped".
        console.warn('[bridge] reconnect replay request failed', err)
      }
    }
  }
}
