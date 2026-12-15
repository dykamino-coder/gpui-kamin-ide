import { agentReplayFloor } from '../../../server/src/shared/agent-retention'
import { signal } from '@preact/signals'
import { AGENT_RETENTION, boundAgentTranscript, boundAgentSlots } from './agent-retention'
import { jsonlEntriesByTab } from './jsonl'

export interface AgentInfo {
  id: string
  name: string
  inputName: string
  description: string
  teamName?: string
  /** running = working; done = finished its task (idle_notification / completed);
   *  error = failed; terminated = kicked/shut down by the lead (not a natural
   *  finish). */
  status: 'running' | 'done' | 'error' | 'stopped' | 'terminated'
  agentType?: string
  taskId?: string
  agentId?: string
  messages: Array<{ from: string; text: string; ts: number }>
  lastSeenAt?: string
  // Completion summary, read from the Agent tool_result's structured
  // `toolUseResult` (not the free-text): richer + more reliable than regex.
  totalTokens?: number
  totalToolUseCount?: number
  durationMs?: number
}

export interface TeamInfo {
  name: string
  description: string
  /** active = live; disbanded = TeamDelete seen (kept so the panel can show the
   *  team was dissolved rather than silently dropping it). */
  status?: 'active' | 'disbanded'
  agents: Map<string, AgentInfo>
}

export interface AgentTreeState {
  cleanupTimer?: ReturnType<typeof setTimeout>
  staleTimer?: ReturnType<typeof setTimeout>
  teams: Map<string, TeamInfo>
  standaloneAgents: Map<string, AgentInfo>
  pendingAgentCalls: Map<string, AgentInfo>
  teamNameAliases: Map<string, string>
  taskIdToAgent: Map<string, AgentInfo>
  agentIdToAgent: Map<string, AgentInfo>
}

export function cancelAgentTimers(tree?: AgentTreeState): void {
  if (!tree) return
  clearTimeout(tree.cleanupTimer)
  clearTimeout(tree.staleTimer)
  delete tree.cleanupTimer
  delete tree.staleTimer
}

export const tabAgentTrees = signal<Map<string, AgentTreeState>>(new Map())
export const tabJsonlLive = signal<Set<string>>(new Set())

export function clearLiveHistory(tabId: string): void {
  const live = tabJsonlLive.peek()
  if (!live.has(tabId)) return
  const next = new Set(live)
  next.delete(tabId)
  tabJsonlLive.value = next
}

/** Finished agents kept per tab so the Agents panel can show HISTORY, not only
 *  the currently-live tree (which prunes done/error agents after 5s). Captured
 *  at prune time. Their transcripts survive in `subagentTileState` (keyed by
 *  tab and agent file identity), so a history row can still open the full chat. */
export const tabAgentHistory = signal<Map<string, AgentInfo[]>>(new Map())

/** Record a finished agent into a tab's history (newest first, de-duped by spawn identity
 *  so another same-name run retains its own history). */
export function recordAgentHistory(tabId: string, batch: readonly AgentInfo[]): void {
  const cur = tabAgentHistory.value
  const latest = new Map<string, AgentInfo>()
  for (let i = batch.length - 1; i >= 0; i--) {
    const agent = batch[i]!
    const key = agentIdentity(agent)
    if (!latest.has(key)) latest.set(key, agent)
  }
  const next = [...latest.values()]
  for (const old of cur.get(tabId) ?? []) {
    if (!latest.has(agentIdentity(old))) next.push(old)
  }
  tabAgentHistory.value = new Map(cur).set(tabId, next)
}

export interface SubagentTileState {
  tabId?: string
  agentName?: string
  agentId?: string
  /** The Agent call that spawned it (the server stamps `_toolUseId` from the
   *  file's .meta.json): a running agent has no file id in the tree yet. */
  toolUseId?: string
  retainedBytes?: number
  touchedAt?: number
  tileKey: string
  entries: any[]
  /** uuid-дедуп: реплей приходит повторно на каждый resync/реаттач, и без
   *  этого транскрипт агента множился (54 записи из 9 реальных). */
  seen?: Set<string>
  seenOffsets?: Set<number>
}
export const subagentTileState = signal<Map<string, SubagentTileState>>(new Map())

/** Which subagent's chat is expanded to fill the whole iframe (null = none).
 *  Keyed by tab and stable spawn identity, so
 *  the fullscreen view and the buttons row resolve the same per-agent entries.
 *  Cleared on tab close and whenever the named agent leaves the active tree. */
export const fullscreenAgentId = signal<string | null>(null)

/** Release a closed tab's per-tab agent state so the memory of a closed session
 *  is freed (onTabClosed used to drop only `tabs`, leaking the agent tree + the
 *  live-flag entry forever → cumulative growth toward the shared WebView2 OOM).
 *  Transcript slots carry the owning tab and are released with it. */
export function clearAgentTabState(tabId: string): void {
  if (tabAgentTrees.value.has(tabId)) {
    cancelAgentTimers(tabAgentTrees.value.get(tabId))
    const m = new Map(tabAgentTrees.value); m.delete(tabId); tabAgentTrees.value = m
  }
  clearLiveHistory(tabId)
  if (tabAgentHistory.value.has(tabId)) {
    const m = new Map(tabAgentHistory.value); m.delete(tabId); tabAgentHistory.value = m
  }
  subagentTileState.value = new Map([...subagentTileState.value].filter(([, state]) => state.tabId !== tabId))
  if (fullscreenAgentId.value) {
    try { if (JSON.parse(fullscreenAgentId.value)[0] === tabId) fullscreenAgentId.value = null }
    catch { fullscreenAgentId.value = null }
  }
}

/** Look up an agent by name across the tab's teams + standalone agents. Shared
 *  by the buttons row and the fullscreen view so both resolve identically. */
export function findAgentByName(tree: AgentTreeState | undefined, name: string): AgentInfo | undefined {
  if (!tree) return undefined
  const solo = tree.standaloneAgents.get(name)
  if (solo) return solo
  for (const team of tree.teams.values()) {
    const a = team.agents.get(name)
    if (a) return a
  }
  return undefined
}

/** Stable tree identity includes team and spawn ID, never display name alone. */
export function agentIdentity(agent: AgentInfo): string {
  return JSON.stringify([agent.teamName ?? '', agent.id])
}
export function agentSelectionKey(tabId: string, agent: AgentInfo): string {
  return JSON.stringify([tabId, agentIdentity(agent)])
}
function transcriptId(id: string): string { return id.replace(/^agent-/, '') }
export function transcriptKey(tabId: string, name: string, agentId?: string): string {
  return JSON.stringify([tabId, agentId ? 'id' : 'name', agentId ? transcriptId(agentId) : name])
}

// A file or spawn takes precedence over legacy name aliases. One cached
// sibling of the same type does not identify a running Agent call.
function transcriptSlot(tabId: string, name: string, agentType?: string, agentId?: string, call?: string): SubagentTileState | undefined {
  const slots = subagentTileState.value
  if (agentId) {
    const exact = slots.get(transcriptKey(tabId, name, agentId))
    if (exact || !agentId.includes('@')) return exact
  }
  let alias: SubagentTileState | undefined
  let ambiguous = false
  for (const slot of slots.values()) {
    if (slot.tabId !== tabId) continue
    if (call && slot.toolUseId === call) return slot
    if (slot.agentName !== name && (!agentType || slot.agentName !== agentType)) continue
    if ((alias && alias !== slot) || (call && slot.toolUseId)) ambiguous = true
    alias = slot
  }
  if (ambiguous || (isAgentCall(call) && !agentId)) return undefined
  return alias
}

function isAgentCall(id?: string): boolean {
  return !!id && /^toolu_[A-Za-z0-9_-]+$/.test(id)
}

export function agentEntries(tabId: string | null, name: string, agentType?: string, agentId?: string, toolUseId?: string): unknown[] {
  return tabId ? transcriptSlot(tabId, name, agentType, agentId, toolUseId)?.entries ?? [] : []
}

/** Listener-owned canonical ingest. Each stable file ID owns one slot in one
 * tab; a same-name file never adopts another ID's transcript. */
export function ingestAgentEntries(tabId: string, agentName: string, entries: any[], agentId?: string): SubagentTileState | undefined {
  if (!entries.length) return
  const key = transcriptKey(tabId, agentName, agentId)
  const map = subagentTileState.value
  let state = map.get(key)
  // An IPC chunk can contain the end of a replaced file and its successor.
  const revision = entries[entries.length - 1]?._agentRev
  if (revision) {
    let first = entries.length - 1
    while (first > 0 && entries[first - 1]?._agentRev === revision) first--
    if (first) entries = entries.slice(first)
    if (state?.entries[0]?._agentRev !== revision) state = undefined
  }
  const toolUseId = entries.find((entry) => typeof entry?._toolUseId === 'string')?._toolUseId as string | undefined
  if (!state) {
    state = { tabId, agentName, agentId, toolUseId, tileKey: '', entries: [...entries] }
  } else {
    const seen = state.seen ?? (state.seen = new Set())
    const floor = agentReplayFloor(state.entries, AGENT_RETENTION.entries)
    const offsets = state.seenOffsets
    const fresh = entries.filter(entry => {
      if (typeof entry._pos === 'number' && (entry._pos < floor || (!entry.uuid && offsets?.has(entry._pos)))) return false
      if (!entry.uuid) return true
      if (seen.has(entry.uuid)) return false
      seen.add(entry.uuid)
      return true
    })
    if (!fresh.length && (!toolUseId || state.toolUseId === toolUseId)) return
    if (toolUseId) state.toolUseId = toolUseId
    for (const entry of fresh) state.entries.push(entry)
  }
  boundAgentTranscript(state)
  const next = new Map(map); next.set(key, state); subagentTileState.value = boundAgentSlots(next)
  return state
}

/** `<name>-<n>@<team>` → `<name>`: the base agent name a subagentId belongs to,
 *  matching how the canonical tile stream keys agents (by agentType). */
function subagentBaseName(subagentId: string): string {
  return subagentId.split('@')[0].replace(/-\d+$/, '')
}

/** Canonical per-agent entries PLUS the LIVE sidechain streaming stub, if that
 *  agent is mid-turn. The stub lives in the main store (hidden from the chat)
 *  with `subagentId` + live deltas already applied — so pulling it here shows an
 *  agent's tokens as they stream, before the (seconds-later) canonical JSONL
 *  lands. De-duped by message.id so a settled turn isn't shown twice. */
export function agentEntriesWithLive(tabId: string | null, name: string, agentType?: string, agentId?: string, teamName?: string, toolUseId?: string): unknown[] {
  const canonical = agentEntries(tabId, name, agentType, agentId, toolUseId) as Array<{ message?: { id?: string } }>
  if (!tabId) return canonical
  const store = (jsonlEntriesByTab.value.get(tabId) ?? []) as Array<{
    __streaming?: boolean; isSidechain?: boolean; subagentId?: string; message?: { id?: string }
  }>
  const targets = new Set([name, agentType].filter((v): v is string => !!v))
  let seen: Set<string | undefined> | undefined
  const live = store.filter((e) => {
    if (e.__streaming === undefined || !e.isSidechain || !e.subagentId) return false
    if (agentId && !agentId.includes('@')) {
      if (transcriptId(e.subagentId) !== transcriptId(agentId)) return false
    } else {
      if (!targets.has(subagentBaseName(e.subagentId)) && !targets.has(e.subagentId)) return false
      if (teamName && e.subagentId.split('@')[1] !== teamName) return false
    }
    const mid = e.message?.id
    if (!mid) return true
    seen ??= new Set(canonical.map(e => e.message?.id))
    return !seen.has(mid)
  })
  return (live.length ? [...canonical, ...live] : canonical).slice(-AGENT_RETENTION.entries)
}

export function agentTranscriptDownloadId(tabId: string | null, name: string, agentType?: string, agentId?: string, call?: string): string | undefined {
  if (!tabId) return undefined
  if (agentId && !agentId.includes('@')) return transcriptId(agentId)
  const file = transcriptSlot(tabId, name, agentType, agentId, call)?.agentId
  return file && !file.includes('@') ? transcriptId(file) : undefined
}

/** The server can resolve a running Agent call through its .meta.json. */
export function agentTranscriptSelection(downloadId: string | undefined, call: string): string | undefined {
  return downloadId ?? (isAgentCall(call) ? call : undefined)
}
