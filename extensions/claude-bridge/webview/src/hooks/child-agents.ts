import { tabAgentTrees, type AgentTreeState, type SubagentTileState } from '../signals/agents'
import { agentOfTranscript, parseAgentEntriesInto, scheduleCleanup, touchAgentAlive } from './useAgentTree'

type Row = { type?: string; message?: { model?: unknown; content?: unknown; [key: string]: unknown }; [key: string]: unknown }
type Block = { type?: string; name?: string; id?: string; tool_use_id?: string; text?: string }

/** A child agent's own transcript names the model it runs and the agents it
 *  spawns. Every engine writes both the same way (an assistant `message.model`
 *  and an `Agent` tool call), so the tree adopts them here: each spawn becomes
 *  a child of the agent whose transcript holds it, at any depth. Nothing else
 *  in a child's transcript (its messages to the lead, its other tools) touches
 *  the tree. Returns true when the tree changed. */
export function adoptChildTranscript(tree: AgentTreeState, child: { name: string; fileId?: string; call?: string }, entries: readonly Row[]): boolean {
  const parent = agentOfTranscript(tree, child.name, child.fileId, child.call)
  let changed = false
  for (let i = entries.length - 1; i >= 0 && parent; i--) {
    const model = entries[i]?.type === 'assistant' ? entries[i]!.message?.model : undefined
    if (typeof model !== 'string' || !model) continue
    if (parent.model !== model) { parent.model = model; changed = true }
    break
  }
  const spawns = new Set(tree.pendingAgentCalls.keys())
  const rows: Row[] = []
  for (const entry of entries) {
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

/** A batch of a child's transcript reached the client (its reader is open). */
export function childEntriesArrived(tabId: string, agentName: string, entries: Row[], agentId?: string, slot?: SubagentTileState): void {
  if (slot) touchAgentAlive(tabId, agentName, agentId, slot.toolUseId)
  const tree = tabAgentTrees.peek().get(tabId)
  if (!tree || !adoptChildTranscript(tree, { name: agentName, fileId: agentId, call: slot?.toolUseId }, entries)) return
  tabAgentTrees.value = new Map(tabAgentTrees.value)
  scheduleCleanup(tabId)
}
