import type { AgentEvent, AgentToolOutput } from '@kamin/bridge-contracts/agent-events'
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

interface Card {
  id: string
  input: Record<string, unknown>
  output: AgentToolOutput[]
  asyncAgentId?: string
}

/** The cards of one call. A spawn's receipt names the thread it started, as
 *  Claude's background Agent receipt does: the child runs on, and a task
 *  notification ends it. A spawn naming several threads is one card per
 *  thread, as several Agent calls in one Claude response are. */
export function toolCards(event: Extract<AgentEvent, { kind: 'tool.completed' }>): Card[] {
  const input = (event.input && typeof event.input === 'object' ? event.input : { value: event.input }) as Record<
    string,
    unknown
  >
  const { id, output } = event
  const agents = Array.isArray(input.agents)
    ? input.agents.filter((a): a is string => typeof a === 'string' && !!a)
    : []
  if (event.tool.source !== 'builtin' || event.tool.name !== 'agent:spawnAgent' || !agents.length)
    return [{ id, input, output }]
  if (agents.length === 1) return [{ id, input, output, asyncAgentId: agents[0] }]
  return agents.map((agent, i) => ({
    id: `${id}:${i}`,
    input: { ...input, agents: [agent] },
    output: output.filter((o) => o.type !== 'text' || (o.text.includes(agent) && !o.text.startsWith('agent_id:'))),
    asyncAgentId: agent,
  }))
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
