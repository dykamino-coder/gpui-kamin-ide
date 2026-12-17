import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { CodexTranscriptProjector, CodexTranscriptEntry } from './transcript'

type Notice = Extract<AgentEvent, { kind: 'notice' }>

// Astra v2 reports a child thread through subAgentActivity without a
// collabAgentToolCall spawn. Keep its stable thread id across both notices.
export function agentActivity(
  item: Record<string, unknown>,
  id: string,
): Pick<Notice, 'level' | 'message' | 'activity'> {
  const kind = String(item.kind)
  const who = String(item.agentPath || item.agentThreadId || 'subagent')
  const thread = item.agentThreadId
  const activity =
    typeof thread === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(thread) ? { thread, kind, id, who } : undefined
  return { level: kind === 'interrupted' ? 'warning' : 'info', message: `Subagent ${who} ${kind}`, activity }
}

/** A spawn's receipt names the one thread it started, as Claude's background
 *  Agent receipt does: the child runs on, and a task notification ends it. */
export function spawnedAgent(event: Extract<AgentEvent, { kind: 'tool.completed' }>): { asyncAgentId?: string } {
  const agents = (event.input as { agents?: unknown } | null)?.agents
  if (event.tool.source !== 'builtin' || event.tool.name !== 'agent:spawnAgent' || !Array.isArray(agents)) return {}
  return agents.length === 1 && typeof agents[0] === 'string' && agents[0] ? { asyncAgentId: agents[0] } : {}
}

export function projectActivity(
  projector: CodexTranscriptProjector,
  event: Notice,
  system: () => CodexTranscriptEntry,
): CodexTranscriptEntry[] {
  const child = event.activity
  if (!child || !event.turnId) return [system()]
  if (child.kind === 'started') {
    return projector.project({
      kind: 'tool.completed',
      at: event.at,
      threadId: event.threadId,
      id: child.id,
      turnId: event.turnId,
      tool: { source: 'builtin', name: 'agent:spawnAgent' },
      input: { description: child.who, agents: [child.thread] },
      status: 'completed',
      output: [{ type: 'text', text: event.message }],
    })
  }
  const row = system()
  if (['completed', 'interrupted', 'failed'].includes(child.kind))
    Object.assign(row, {
      subtype: 'task_notification',
      task_id: child.thread,
      status: child.kind === 'interrupted' ? 'stopped' : child.kind,
    })
  return [row]
}
