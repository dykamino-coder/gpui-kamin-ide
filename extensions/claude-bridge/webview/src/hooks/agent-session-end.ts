import { lineEngine } from '@kamin/bridge-contracts/engine-accounting'
import type { AgentTreeState } from '../signals/agent-tree-types'
import { engineName } from '../lib/engine-icon'

// An agent lives in the process of the engine that spawned it. A move of the
// chat to another engine retires that process with its children, and no record
// of theirs will follow: the engine_switch marker is their end. One rule for
// every engine; a model change within one engine leaves its agents running.
const spawnedBy = new WeakMap<AgentTreeState, Map<string, string>>()

/** Remembers the engine of each spawn, and ends the agents an engine switch left. */
export function endAgentsWithSession(tree: AgentTreeState, entry: any): boolean {
  if (entry?.type === 'assistant' && Array.isArray(entry.message?.content)) {
    let engines = spawnedBy.get(tree)
    for (const block of entry.message.content) {
      if (block?.type !== 'tool_use' || block.name !== 'Agent' || typeof block.id !== 'string') continue
      if (!engines) spawnedBy.set(tree, (engines = new Map()))
      engines.set(block.id, lineEngine(entry))
    }
    return false
  }
  if (entry?.type !== 'system' || entry.subtype !== 'engine_switch' || typeof entry.engine !== 'string') return false
  let changed = false
  for (const agent of tree.pendingAgentCalls.values()) {
    const engine = spawnedBy.get(tree)?.get(agent.id) ?? 'claude'
    if (agent.status !== 'running' || engine === entry.engine) continue
    agent.status = 'stopped'
    agent.endReason = `Ended with the ${engineName(engine)} session: the chat moved to ${engineName(entry.engine)}`
    if (typeof entry.timestamp === 'string') agent.lastSeenAt = entry.timestamp
    changed = true
  }
  return changed
}
