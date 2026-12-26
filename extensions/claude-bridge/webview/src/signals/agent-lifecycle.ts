import {
  adoptChildIndex, adoptChildTranscript, agentOfTranscript, createAgentTree, endSilentAgents, joinFinishedAgents, readAgentRecords, takeFinishedAgents,
  type AgentTranscript, type AgentTree, type ChildAgentRecord,
} from '@kamin/bridge-client/chat-view'
import { engineName } from '../lib/engine-icon'
import { agentTimers, tabAgentHistory, tabAgentTrees } from './agents'

// Keeps the published agent trees: what reaches the client is read by the
// library's rules, and the agents that finished move to the tab's history.

/** An unpublished tree that names engines as this page does. */
export const newAgentTree = (): AgentTree => createAgentTree(engineName)

/** The trees are changed in place: a new map tells the readers. */
function publish(tabId: string, tree: AgentTree): void {
  tabAgentTrees.value = new Map(tabAgentTrees.peek()).set(tabId, tree)
}

/** Reads live records into the tab's tree. Returns true if anything changed. */
export function parseAgentEntries(tabId: string, entries: readonly unknown[]): boolean {
  const known = tabAgentTrees.peek().get(tabId)
  const tree = known ?? newAgentTree()
  const changed = readAgentRecords(tree, entries)
  if (changed) publish(tabId, tree)
  else if (!known) tabAgentTrees.peek().set(tabId, tree) // what it noted (a follow-up's call) is for later records
  return changed
}

function archiveFinished(tabId: string, tree: AgentTree): boolean {
  const { finished, changed } = takeFinishedAgents(tree)
  if (finished.length)
    tabAgentHistory.value = new Map(tabAgentHistory.peek()).set(tabId, joinFinishedAgents(tabAgentHistory.peek().get(tabId) ?? [], finished))
  if (changed) publish(tabId, tree)
  return changed
}

/** The history is loaded: its finished agents leave the tree, and the running
 *  ones have to show a sign of life. */
export function markAllAgentsExited(tabId: string): boolean {
  const tree = tabAgentTrees.peek().get(tabId)
  if (!tree) return false
  const changed = archiveFinished(tabId, tree)
  if (tree.teams.size || tree.standaloneAgents.size) scheduleSilentEnd(tabId, tree)
  return changed
}

/** A running agent without a new record for so long died with its engine's
 *  process: resuming a dead session leaves its calls open. Long background
 *  agents think for minutes between the records of their own file. */
const SILENT_AGENT_MS = 900_000

function scheduleSilentEnd(tabId: string, tree: AgentTree): void {
  const timers = agentTimers(tree)
  if (timers.silent !== undefined) return
  const since = Date.now()
  timers.silent = setTimeout(() => {
    delete timers.silent
    if (tabAgentTrees.peek().get(tabId) !== tree || !endSilentAgents(tree, since)) return
    publish(tabId, tree)
    scheduleCleanup(tabId)
  }, SILENT_AGENT_MS)
}

/** Finished agents stay among the live ones for a moment, then move to history. */
export function scheduleCleanup(tabId: string): void {
  const tree = tabAgentTrees.peek().get(tabId)
  if (!tree) return
  const timers = agentTimers(tree)
  if (timers.cleanup !== undefined) return
  timers.cleanup = setTimeout(() => {
    delete timers.cleanup
    if (tabAgentTrees.peek().get(tabId) === tree) archiveFinished(tabId, tree)
  }, 5000)
}

/** The server's child index changed: the live tree adopts it. */
export function childIndexArrived(tabId: string, records: readonly ChildAgentRecord[], spawns?: readonly unknown[]): void {
  const tree = tabAgentTrees.peek().get(tabId) ?? newAgentTree()
  if (!adoptChildIndex(tree, records, spawns)) return
  publish(tabId, tree)
  scheduleCleanup(tabId)
}

/** A batch of a child's transcript reached the client (its reader is open). Its
 *  agent is alive even when it sends the lead nothing. */
export function childEntriesArrived(tabId: string, agentName: string, entries: readonly unknown[], agentId?: string, transcript?: AgentTranscript): void {
  const tree = tabAgentTrees.peek().get(tabId)
  if (!tree) return
  const agent = transcript && agentOfTranscript(tree, agentName, agentId, transcript.toolUseId)
  if (agent) agent.lastSeenAt = new Date().toISOString()
  if (!adoptChildTranscript(tree, { name: agentName, fileId: agentId, call: transcript?.toolUseId }, entries)) return
  publish(tabId, tree)
  scheduleCleanup(tabId)
}
