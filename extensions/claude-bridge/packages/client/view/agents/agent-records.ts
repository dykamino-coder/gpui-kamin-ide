// Reads the records of a chat into its agent tree. Replay builds the tree the
// same way as live records: a call and its result, and the notices of an end,
// close by the end of the replay, so an agent that finished long ago arrives
// finished and one whose call is still open is running.
import { agentNotices, isAgentTerminal } from '../../session/agent-receipt.js'
import { readAgentCall } from './agent-calls.js'
import { readAgentResult } from './agent-results.js'
import { endAgentsWithSession } from './agent-session-end.js'
import type { AgentInfo, AgentTree } from './agent-tree.js'
import { applyFollowUps } from './teammate-follow-up.js'
import { applyTeammateNotices } from './teammate-notices.js'

/** The parts of a stored record the tree reads. */
export interface AgentRecord {
  type?: string
  subtype?: string
  timestamp?: string
  engine?: string
  message?: { content?: unknown }
  toolUseResult?: AgentCallResult
  task_type?: string
  task_id?: string
  description?: string
  status?: string
}

/** What the CLI stored of a finished Agent call, beside its text. */
export interface AgentCallResult {
  status?: unknown
  agentType?: unknown
  agentId?: unknown
  totalTokens?: unknown
  totalToolUseCount?: unknown
  totalDurationMs?: unknown
  resolvedModel?: unknown
}

export interface AgentBlock {
  type?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  text?: string
  tool_use_id?: string
  is_error?: boolean
  asyncAgentId?: unknown
  content?: unknown
}

/** Reads records into `tree`, in the order given. Returns true when it changed. */
export function readAgentRecords(tree: AgentTree, records: readonly unknown[]): boolean {
  let changed = false
  for (const raw of records) {
    const record = raw as AgentRecord
    changed = endAgentsWithSession(tree, record) || changed
    const content = record.message?.content
    if (record.type === 'assistant' && Array.isArray(content)) {
      for (const block of content as AgentBlock[])
        if (block.type === 'tool_use') changed = readAgentCall(tree, block, record.timestamp) || changed
    }
    // A teammate's idle notice and a background task's notice are STRING content
    // of a user record, a call's result is an array: both are read (INC-2026-0002).
    if (record.type === 'user') {
      if (Array.isArray(content)) {
        for (const block of content as AgentBlock[])
          if (block.type === 'tool_result' && block.tool_use_id) changed = readAgentResult(tree, block, record) || changed
      }
      changed = readNotices(tree, textOf(content), record.timestamp) || changed
    }
    if (record.type === 'system') changed = readTaskRecord(tree, record) || changed
  }
  return applyFollowUps(tree) || changed
}

/** The text of a user record, its tool results included. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content as AgentBlock[]) {
    if (block.type === 'text' && block.text) parts.push(block.text)
    if (block.type !== 'tool_result' || !block.content) continue
    if (typeof block.content === 'string') parts.push(block.content)
    else if (Array.isArray(block.content)) {
      for (const sub of block.content as AgentBlock[]) if (sub.type === 'text' && sub.text) parts.push(sub.text)
    }
  }
  return parts.join('\n')
}

/** The end of a background agent is a task notice with its id: the only sign of
 *  it, because the result of its call was the echo of the launch. */
function readNotices(tree: AgentTree, text: string, timestamp: string | undefined): boolean {
  let changed = false
  if (text.includes('<task-notification>')) {
    for (const { child, status } of agentNotices(text)) {
      const agent = tree.agentIdToAgent.get(child)
      if (agent?.status !== 'running') continue
      agent.status = status === 'completed' ? 'done' : status === 'stopped' ? 'stopped' : 'error'
      agent.lastSeenAt = timestamp || agent.lastSeenAt
      changed = true
    }
  }
  return applyTeammateNotices(tree, text, timestamp) || changed
}

function readTaskRecord(tree: AgentTree, record: AgentRecord): boolean {
  const { task_id: taskId, status } = record
  if (!taskId) return false
  if (record.subtype === 'task_started' && record.task_type === 'in_process_teammate') {
    const agent = startedAgent(tree, record.description || '')
    if (agent) {
      agent.taskId = taskId
      tree.taskIdToAgent.set(taskId, agent)
    }
    return false
  }
  if (record.subtype !== 'task_notification' || !isAgentTerminal(status)) return false
  const agent = tree.taskIdToAgent.get(taskId)
  if (agent?.status !== 'running') return false
  agent.status = status === 'stopped' ? 'stopped' : status === 'failed' ? 'error' : 'done'
  return true
}

/** The running agent without a task that a started task means: by its description, else the first one. */
function startedAgent(tree: AgentTree, description: string): AgentInfo | undefined {
  const among = (agents: Iterable<AgentInfo>, found?: AgentInfo): AgentInfo | undefined => {
    for (const agent of agents)
      if (agent.status === 'running' && !agent.taskId && (!found || (description && agent.description.includes(description)))) found = agent
    return found
  }
  let matched: AgentInfo | undefined
  for (const team of tree.teams.values()) matched = among(team.agents.values(), matched)
  return matched ?? among(tree.standaloneAgents.values())
}
