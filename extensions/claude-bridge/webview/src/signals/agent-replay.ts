import { AgentReplays } from '@kamin/bridge-client/chat-view'
import { newAgentTree } from './agent-lifecycle'
import { cancelAgentTimers, tabAgentTrees } from './agents'

/** The replays of agent history being collected. Nothing here is visible: the
 *  panel keeps reading the last published tree in `tabAgentTrees` until
 *  `publishAgentReplay` swaps it. */
export const agentReplays = new AgentReplays()

/** Publishes the tree of a completed replay in ONE signal update. A stale
 *  generation is dropped without touching the published tree. */
export function publishAgentReplay(tabId: string, generation: number): boolean {
  const tree = agentReplays.finish(tabId, generation, newAgentTree())
  if (!tree) return false
  cancelAgentTimers(tabAgentTrees.peek().get(tabId))
  tabAgentTrees.value = new Map(tabAgentTrees.peek()).set(tabId, tree)
  return true
}
