import { lineEngine } from '../../session/line-engine.js'
import type { AgentBlock, AgentRecord } from './agent-records.js'
import type { AgentTree } from './agent-tree.js'

// An agent lives in the process of the engine that spawned it. A move of the
// chat to another engine retires that process with its children, and no record
// of theirs will follow: the engine_switch marker is their end. One rule for
// every engine; a model change within one engine leaves its agents running.
const spawnedBy = new WeakMap<AgentTree, Map<string, string>>()

/** Remembers the engine of each spawn, and ends the agents an engine switch left. */
export function endAgentsWithSession(tree: AgentTree, entry: AgentRecord): boolean {
  if (entry.type === 'assistant' && Array.isArray(entry.message?.content)) {
    let engines = spawnedBy.get(tree)
    for (const block of entry.message.content as AgentBlock[]) {
      if (block?.type !== 'tool_use' || block.name !== 'Agent' || typeof block.id !== 'string') continue
      if (!engines) spawnedBy.set(tree, (engines = new Map()))
      engines.set(block.id, lineEngine(entry))
    }
    return false
  }
  if (entry.type !== 'system' || entry.subtype !== 'engine_switch' || typeof entry.engine !== 'string') return false
  let changed = false
  for (const agent of tree.pendingAgentCalls.values()) {
    const engine = spawnedBy.get(tree)?.get(agent.id) ?? 'claude'
    if (agent.status !== 'running' || engine === entry.engine) continue
    agent.status = 'stopped'
    agent.endReason = `Ended with the ${tree.engineName(engine)} session: the chat moved to ${tree.engineName(entry.engine)}`
    if (typeof entry.timestamp === 'string') agent.lastSeenAt = entry.timestamp
    changed = true
  }
  return changed
}
