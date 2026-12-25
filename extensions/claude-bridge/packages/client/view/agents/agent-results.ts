// What the result of an Agent call tells: who was launched, under which name and
// file, what a finished one used, and whether the call's end is the agent's.
import { agentReceipt } from '../../session/agent-receipt.js'
import type { AgentBlock, AgentCallResult, AgentRecord } from './agent-records.js'
import { availableName, membersOf, type AgentInfo, type AgentTree } from './agent-tree.js'
import { acknowledgeFollowUp } from './teammate-follow-up.js'

export function readAgentResult(tree: AgentTree, block: AgentBlock, { timestamp, toolUseResult }: AgentRecord): boolean {
  const changed = acknowledgeFollowUp(tree, block.tool_use_id, timestamp, !!block.is_error)
  const agent = tree.pendingAgentCalls.get(block.tool_use_id!)
  if (!agent) return changed
  agent.lastSeenAt = timestamp || agent.lastSeenAt
  if (!block.is_error && typeof block.asyncAgentId === 'string' && block.asyncAgentId) {
    agent.agentId = agent.taskId = block.asyncAgentId
    tree.agentIdToAgent.set(block.asyncAgentId, agent)
    tree.taskIdToAgent.set(block.asyncAgentId, agent)
    return true
  }
  const receipt = agentReceipt(block.content)
  const before = agent.status
  if (toolUseResult) takeResult(agent, toolUseResult, receipt.background)
  const renamed = receipt.name ? rename(tree, agent, receipt.name) : false
  const bound = bindFile(tree, agent, receipt.teammateId || (typeof toolUseResult?.agentId === 'string' ? toolUseResult.agentId : receipt.fileId))
  if (agent.status === 'running') {
    if (block.is_error) agent.status = 'error'
    // Teammates finish via idle_notification. Only blocking calls finish here.
    else if (!agent.teamName && !receipt.background && toolUseResult?.status !== 'teammate_spawned' && !receipt.teammate) agent.status = 'done'
  }
  return changed || renamed || bound || agent.status !== before
}

function takeResult(agent: AgentInfo, result: AgentCallResult, background: boolean): void {
  if (typeof result.agentType === 'string' && !agent.agentType) agent.agentType = result.agentType
  if (typeof result.totalTokens === 'number') agent.totalTokens = result.totalTokens
  if (typeof result.totalToolUseCount === 'number') agent.totalToolUseCount = result.totalToolUseCount
  if (typeof result.totalDurationMs === 'number') agent.durationMs = result.totalDurationMs
  if (typeof result.resolvedModel === 'string' && result.resolvedModel) agent.model = result.resolvedModel
  if (background || agent.status !== 'running') return
  if (result.status === 'completed') agent.status = 'done'
  else if (result.status === 'error' || result.status === 'failed') agent.status = 'error'
}

function rename(tree: AgentTree, agent: AgentInfo, name: string): boolean {
  if (name === agent.name) return false
  const members = membersOf(tree, agent.teamName)
  const label = availableName(members, name, agent)
  if (label === agent.name || members.get(agent.name) !== agent) return false
  members.delete(agent.name)
  agent.name = label
  members.set(label, agent)
  return true
}

function bindFile(tree: AgentTree, agent: AgentInfo, fileId: string | undefined): boolean {
  if (!fileId || agent.agentId) return false
  agent.agentId = fileId
  tree.agentIdToAgent.set(fileId, agent)
  return true
}
