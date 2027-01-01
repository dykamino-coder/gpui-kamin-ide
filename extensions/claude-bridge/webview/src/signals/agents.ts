import { AGENT_RETENTION } from '@kamin/bridge-client/transcript'
import {
  addAgentRecords, agentBaseName, agentIdentity, agentTranscriptFile, findAgentTranscript, isAgentFile, sameAgentFile,
  type AgentInfo, type AgentTranscript, type AgentTranscriptRecord, type AgentTranscripts, type AgentTree,
} from '@kamin/bridge-client/chat-view'
import { signal } from '@preact/signals'
import { getJsonlEntries } from './jsonl'

interface AgentTimers {
  cleanup?: ReturnType<typeof setTimeout>
  silent?: ReturnType<typeof setTimeout>
}
const timersOf = new WeakMap<AgentTree, AgentTimers>()
export function agentTimers(tree: AgentTree): AgentTimers {
  let timers = timersOf.get(tree)
  if (!timers) timersOf.set(tree, (timers = {}))
  return timers
}
export function cancelAgentTimers(tree?: AgentTree): void {
  const timers = tree && timersOf.get(tree)
  if (!timers) return
  clearTimeout(timers.cleanup)
  clearTimeout(timers.silent)
  timersOf.delete(tree)
}

export const tabAgentTrees = signal<Map<string, AgentTree>>(new Map())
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

export const subagentTileState = signal<AgentTranscripts>(new Map())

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

export function agentSelectionKey(tabId: string, agent: AgentInfo): string {
  return JSON.stringify([tabId, agentIdentity(agent)])
}

/** A batch of an agent's file joins its transcript. Undefined when it brings nothing new. */
export function ingestAgentEntries(tabId: string, agentName: string, entries: readonly AgentTranscriptRecord[], agentId?: string): AgentTranscript | undefined {
  const added = addAgentRecords(subagentTileState.peek(), { tabId, agentName, agentId }, entries)
  if (added) subagentTileState.value = added.transcripts
  return added?.transcript
}

/** Canonical per-agent entries PLUS the LIVE sidechain streaming stub, if that
 *  agent is mid-turn. The stub lives in the main store (hidden from the chat)
 *  with `subagentId` + live deltas already applied — so pulling it here shows an
 *  agent's tokens as they stream, before the (seconds-later) canonical JSONL
 *  lands. De-duped by message.id so a settled turn isn't shown twice. */
export function agentEntriesWithLive(tabId: string | null, name: string, agentType?: string, agentId?: string, teamName?: string, toolUseId?: string): unknown[] {
  const canonical = (tabId ? findAgentTranscript(subagentTileState.value, tabId, { name, agentType, agentId, call: toolUseId })?.entries ?? [] : []) as Array<{ message?: { id?: string } }>
  if (!tabId) return canonical
  const store = getJsonlEntries(tabId) as Array<{
    __streaming?: boolean; isSidechain?: boolean; subagentId?: string; message?: { id?: string }
  }>
  const targets = new Set([name, agentType].filter((v): v is string => !!v))
  let seen: Set<string | undefined> | undefined
  const live = store.filter((e) => {
    if (e.__streaming === undefined || !e.isSidechain || !e.subagentId) return false
    if (isAgentFile(agentId)) {
      if (!sameAgentFile(e.subagentId, agentId)) return false
    } else {
      if (!targets.has(agentBaseName(e.subagentId)) && !targets.has(e.subagentId)) return false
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
  return tabId ? agentTranscriptFile(agentId, findAgentTranscript(subagentTileState.value, tabId, { name, agentType, agentId, call })) : undefined
}
