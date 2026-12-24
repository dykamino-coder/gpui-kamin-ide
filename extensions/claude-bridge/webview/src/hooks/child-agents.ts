import { tabAgentTrees, type AgentInfo, type AgentTreeState, type SubagentTileState } from '../signals/agents'
import type { ChildAgentRecord } from '../signals/agent-tree-types'
import { agentOfTranscript, createAgentTree, parseAgentEntriesInto, scheduleCleanup, touchAgentAlive } from './useAgentTree'
import { childJournalModel } from '@kamin/bridge-agent-journal/model'

type Row = { type?: string; message?: { model?: unknown; content?: unknown; [key: string]: unknown }; [key: string]: unknown }
type Block = { type?: string; name?: string; id?: string; tool_use_id?: string; text?: string }

/** A child agent's own transcript names the model it runs and the agents it
 *  spawns. Journal model metadata and `Agent` tool calls let the tree adopt
 *  them here: each spawn becomes
 *  a child of the agent whose transcript holds it, at any depth. Nothing else
 *  in a child's transcript (its messages to the lead, its other tools) touches
 *  the tree. Returns true when the tree changed. */
export function adoptChildTranscript(tree: AgentTreeState, child: { name: string; fileId?: string; call?: string }, entries: readonly Row[]): boolean {
  const parent = agentOfTranscript(tree, child.name, child.fileId, child.call)
  let changed = false
  for (let i = entries.length - 1; i >= 0 && parent; i--) {
    const model = childJournalModel(entries[i])
    if (!model) continue
    if (parent.model !== model) { parent.model = model; changed = true }
    break
  }
  const spawns = new Set(tree.pendingAgentCalls.keys())
  const rows: Row[] = []
  for (const entry of entries) {
    // A launched child's end, as the Codex and Antigravity journals write it.
    if (entry?.type === 'system' && entry.subtype === 'task_notification') rows.push(entry)
    const content = entry?.message?.content
    if (!Array.isArray(content)) continue
    const kept = (content as Block[]).filter((block) => {
      if (entry.type === 'assistant') {
        if (block?.type !== 'tool_use' || block.name !== 'Agent' || !block.id) return false
        spawns.add(block.id)
        return true
      }
      if (entry.type !== 'user') return false
      if (block?.type === 'tool_result') return !!block.tool_use_id && spawns.has(block.tool_use_id)
      return block?.type === 'text' && typeof block.text === 'string' && block.text.includes('<task-notification>')
    })
    if (kept.length) rows.push({ ...entry, message: { ...entry.message, content: kept } })
  }
  if (!rows.length) return changed
  const known = new Set(tree.pendingAgentCalls.keys())
  changed = parseAgentEntriesInto(tree, rows) || changed
  for (const [call, agent] of tree.pendingAgentCalls) {
    if (known.has(call) || !parent || agent === parent) continue
    agent.parentId = parent.id
    changed = true
  }
  return changed
}

const ENDED = { completed: 'done', failed: 'error', stopped: 'stopped' } as const

/** Places every indexed child in `tree` as its own transcript would: its model,
 *  the agents it spawned (at any depth) and how it ended. A running child of the
 *  session whose spawn is outside the loaded history joins by its spawn in the
 *  index (`spawns`), or as launched when the index no longer has it. */
export function adoptChildIndex(tree: AgentTreeState, records: readonly ChildAgentRecord[], spawns: readonly unknown[] = []): boolean {
  let changed = false
  for (const record of records) {
    let agent = agentOfTranscript(tree, record.id, record.id, record.call)
    if (!agent && record.parent === null && record.state === 'running') {
      const call = record.call ?? `index-${record.id}`
      const known = (spawns as readonly Row[]).filter((row) => Array.isArray(row.message?.content) && (row.message.content as Block[]).some((block) => (block.id ?? block.tool_use_id) === call))
      const content = [{ type: 'tool_use', name: 'Agent', id: call, input: { description: record.type ?? record.id, subagent_type: record.type } }]
      const receipt = [{ type: 'tool_result', tool_use_id: call, asyncAgentId: record.id, content: 'Async agent launched' }]
      changed = parseAgentEntriesInto(tree, known.length ? known : [{ type: 'assistant', message: { content } }, { type: 'user', message: { content: receipt } }]) || changed
      agent = agentOfTranscript(tree, record.id, record.id, call)
    }
    const model = record.model ? [{ type: 'assistant', message: { model: record.model } }] : []
    changed = adoptChildTranscript(tree, { name: record.id, fileId: record.id, call: record.call }, [...model, ...((record.rows ?? []) as Row[])]) || changed
    const ended = record.state in ENDED ? ENDED[record.state as keyof typeof ENDED] : undefined
    if (agent && ended && agent.status === 'running') { agent.status = ended; if (record.endReason) agent.endReason = record.endReason; changed = true }
    if (agent && record.type && !agent.agentType) { agent.agentType = record.type; changed = true }
  }
  return changed
}

/** The finished agents of the server's bounded index (the session's spawns and
 *  their child records), for the agents the live tree no longer holds. */
export function archivedAgents(rows: readonly unknown[] | undefined, childAgents: readonly ChildAgentRecord[] | undefined): AgentInfo[] {
  if (!rows?.length) return []
  const snapshot = createAgentTree()
  parseAgentEntriesInto(snapshot, rows as Row[])
  if (childAgents) adoptChildIndex(snapshot, childAgents) // finished children at any depth
  // A receipt alone cannot prove the child is still running after a restart.
  return [...snapshot.pendingAgentCalls.values()].filter(agent => agent.status !== 'running').reverse()
}

/** The server's child index changed: the live tree adopts it. */
export function childIndexArrived(tabId: string, records: readonly ChildAgentRecord[], spawns?: readonly unknown[]): void {
  const tree = tabAgentTrees.peek().get(tabId) ?? createAgentTree()
  if (!adoptChildIndex(tree, records, spawns)) return
  tabAgentTrees.value = new Map(tabAgentTrees.value).set(tabId, tree)
  scheduleCleanup(tabId)
}

/** A batch of a child's transcript reached the client (its reader is open). */
export function childEntriesArrived(tabId: string, agentName: string, entries: Row[], agentId?: string, slot?: SubagentTileState): void {
  if (slot) touchAgentAlive(tabId, agentName, agentId, slot.toolUseId)
  const tree = tabAgentTrees.peek().get(tabId)
  if (!tree || !adoptChildTranscript(tree, { name: agentName, fileId: agentId, call: slot?.toolUseId }, entries)) return
  tabAgentTrees.value = new Map(tabAgentTrees.value)
  scheduleCleanup(tabId)
}
