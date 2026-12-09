// ============================================================================
// Codex app-server ThreadItem -> normalized AgentEvent projection helpers.
//
// Extracted from normalize.ts so notification dispatch and ThreadItem field
// projection stay focused and under 250 lines each.
// ============================================================================

import type { AgentEvent, AgentToolOutput, AgentToolRef } from '../../shared/agent-events'
import type { ItemNotification, ThreadItem } from './protocol'

type Ev = AgentEvent
type Item = Record<string, unknown> & { type: string; id?: string }

/** Opens the session context Bridge sends in front of a turn's message
 *  (session-codex.ts): it is for the model, the chat shows the message only. */
export const SESSION_CONTEXT_OPEN = '<bridge_session_context>'

export function userContent(item: Item): { text: string; media: Array<{ type: 'image'; url: string }> } {
  const content = Array.isArray(item.content)
    ? (item.content as Array<{ type?: string; text?: string; url?: string; path?: string; name?: string }>)
    : []
  const textParts: string[] = []
  const media: Array<{ type: 'image'; url: string }> = []
  for (const c of content) {
    if (c.type === 'text' && typeof c.text === 'string' && !c.text.startsWith(SESSION_CONTEXT_OPEN)) {
      textParts.push(c.text)
    } else if (c.type === 'image' && typeof c.url === 'string' && c.url) {
      media.push({ type: 'image', url: c.url })
    } else if (c.type === 'localImage' && typeof c.path === 'string' && c.path) {
      media.push({ type: 'image', url: c.path })
    } else if ((c.type === 'skill' || c.type === 'mention') && typeof c.name === 'string' && c.name) {
      textParts.push(`@${c.name}`)
    }
  }
  return { text: textParts.join('\n'), media }
}

export function mcpOutput(result: unknown): AgentToolOutput[] {
  const content = (result as { content?: unknown[] } | null)?.content
  if (!Array.isArray(content)) return []
  return content.map((block): AgentToolOutput => {
    const b = block as { type?: string; text?: string; data?: string; mimeType?: string }
    if (b.type === 'text' && typeof b.text === 'string') return { type: 'text', text: b.text }
    if (b.type === 'image' && typeof b.data === 'string') {
      return { type: 'image', url: `data:${b.mimeType ?? 'image/png'};base64,${b.data}` }
    }
    return { type: 'json', value: block }
  })
}

export function dynamicOutput(items: unknown): AgentToolOutput[] {
  if (!Array.isArray(items)) return []
  return items.map((it): AgentToolOutput => {
    const x = it as { type?: string; text?: string; imageUrl?: string }
    if (x.type === 'inputText' && typeof x.text === 'string') return { type: 'text', text: x.text }
    if (x.type === 'inputImage' && typeof x.imageUrl === 'string') return { type: 'image', url: x.imageUrl }
    return { type: 'json', value: it }
  })
}

export function toolRef(item: Item): AgentToolRef | undefined {
  if (item.type === 'mcpToolCall') return { source: 'mcp', server: String(item.server), name: String(item.tool) }
  if (item.type === 'dynamicToolCall') {
    return { source: 'dynamic', ...(item.namespace ? { server: String(item.namespace) } : {}), name: String(item.tool) }
  }
  if (item.type === 'commandExecution') return { source: 'builtin', name: 'command' }
  if (item.type === 'fileChange') return { source: 'builtin', name: 'file_change' }
  if (item.type === 'webSearch') return { source: 'builtin', name: 'web_search' }
  return undefined
}

export function toolInput(item: Item): unknown {
  if (item.type === 'commandExecution') return { command: item.command }
  if (item.type === 'fileChange') return { changes: item.changes }
  if (item.type === 'webSearch') return { query: item.query, ...(item.action ? { action: item.action } : {}) }
  return item.arguments
}

export function toolCompleted(
  item: Item,
  tool: AgentToolRef,
  input: unknown,
  id: string,
  turnId: string,
  b: { threadId: string; at: number },
): Ev {
  const durationMs = typeof item.durationMs === 'number' ? { durationMs: item.durationMs } : {}
  if (item.type === 'mcpToolCall') {
    const error = (item.error as { message?: string } | null)?.message
    return {
      ...b,
      kind: 'tool.completed',
      id,
      turnId,
      tool,
      input,
      status: item.status === 'failed' ? 'failed' : 'completed',
      output: mcpOutput(item.result),
      ...(error ? { error } : {}),
      ...durationMs,
    }
  }
  if (item.type === 'dynamicToolCall') {
    return {
      ...b,
      kind: 'tool.completed',
      id,
      turnId,
      tool,
      input,
      status: item.status === 'failed' || item.success === false ? 'failed' : 'completed',
      output: dynamicOutput(item.contentItems),
      ...durationMs,
    }
  }
  if (item.type === 'webSearch') {
    const results = Array.isArray(item.results)
      ? item.results.map((value): AgentToolOutput => ({ type: 'json', value }))
      : []
    return { ...b, kind: 'tool.completed', id, turnId, tool, input, status: 'completed', output: results }
  }
  const status = String(item.status)
  const output: AgentToolOutput[] =
    typeof item.aggregatedOutput === 'string' && item.aggregatedOutput
      ? [{ type: 'text', text: item.aggregatedOutput }]
      : []
  return {
    ...b,
    kind: 'tool.completed',
    id,
    turnId,
    tool,
    input,
    status: status === 'declined' ? 'declined' : status === 'completed' ? 'completed' : 'failed',
    output,
    ...durationMs,
  }
}

export function normalizeItem(
  completed: boolean,
  n: ItemNotification,
  base: { threadId: string; at: number },
  reasoningStarts: Map<string, number>,
): Ev[] {
  const item = n.item as ThreadItem as Item
  const turnId = n.turnId
  const at = (completed ? n.completedAtMs : n.startedAtMs) ?? base.at
  const b = { threadId: base.threadId || n.threadId, at }
  const id = String(item.id ?? '')
  switch (item.type) {
    case 'userMessage': {
      if (!completed) return []
      const parsed = userContent(item)
      return [
        {
          ...b,
          kind: 'message.user',
          id,
          turnId,
          text: parsed.text,
          ...(parsed.media.length ? { media: parsed.media } : {}),
        },
      ]
    }
    case 'agentMessage':
      return completed ? [{ ...b, kind: 'message.assistant', id, turnId, text: String(item.text ?? '') }] : []
    // The plan a Plan-mode turn proposes: shown in the chat as the answer it
    // is, and offered for approval when the turn ends (session-codex.ts).
    case 'plan':
      return completed && typeof item.text === 'string' && item.text.trim()
        ? [{ ...b, kind: 'message.assistant', id, turnId, text: item.text, plan: true }]
        : []
    case 'reasoning': {
      if (!completed) {
        if (id && typeof n.startedAtMs === 'number') {
          reasoningStarts.set(id, n.startedAtMs)
          if (reasoningStarts.size > 64) reasoningStarts.delete(reasoningStarts.keys().next().value!)
        }
        return []
      }
      const startedAt = n.startedAtMs ?? (id ? reasoningStarts.get(id) : undefined)
      if (id) reasoningStarts.delete(id)
      const durationMs =
        typeof startedAt === 'number' && typeof n.completedAtMs === 'number' && n.completedAtMs >= startedAt
          ? n.completedAtMs - startedAt
          : undefined
      return [
        {
          ...b,
          kind: 'reasoning',
          id,
          turnId,
          summary: (item.summary as string[] | undefined) ?? [],
          content: (item.content as string[] | undefined) ?? [],
          ...(durationMs !== undefined ? { durationMs } : {}),
        },
      ]
    }
    // A review turn (review/start, /review): its result is the turn's answer;
    // the entered item only names what is reviewed.
    case 'enteredReviewMode':
      return []
    case 'exitedReviewMode':
      return completed && typeof item.review === 'string' && item.review.trim()
        ? [{ ...b, kind: 'message.assistant', id, turnId, text: item.review }]
        : []
    case 'contextCompaction':
      return [{ ...b, kind: completed ? 'context.compaction' : 'context.compacting', turnId, id }]
    case 'mcpToolCall':
    case 'dynamicToolCall':
    case 'commandExecution':
    case 'fileChange':
    case 'webSearch': {
      // webSearch: provider-side search (enabled like Claude's WebSearch), runs at OpenAI.
      const tool = toolRef(item)!
      const input = toolInput(item)
      if (!completed) return [{ ...b, kind: 'tool.started', id, turnId, tool, input }]
      return [toolCompleted(item, tool, input, id, turnId, b)]
    }
    case 'collabAgentToolCall': {
      // A subagent call (spawn, message, wait, close…) is a tool call in the
      // chat, as Claude's Agent tool is; its result is what the agents report.
      const tool: AgentToolRef = { source: 'builtin', name: `agent:${String(item.tool)}` }
      const input = {
        ...(typeof item.prompt === 'string' ? { prompt: item.prompt } : {}),
        ...(typeof item.model === 'string' ? { model: item.model } : {}),
        agents: Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.map(String) : [],
      }
      if (!completed) return [{ ...b, kind: 'tool.started', id, turnId, tool, input }]
      const states = (item.agentsStates ?? {}) as Record<string, { status?: string; message?: string | null }>
      const output: AgentToolOutput[] = Object.entries(states).map(([agent, state]) => ({
        type: 'text',
        text: `${agent} (${String(state.status)})${state.message ? `: ${state.message}` : ''}`,
      }))
      // The spawned thread is the subagent's transcript (subagents/agent-<id>),
      // named the way Claude's Agent result names its agent.
      if (item.tool === 'spawnAgent' && input.agents[0])
        output.push({ type: 'text', text: `agent_id: ${input.agents[0]}` })
      const status = item.status === 'completed' ? 'completed' : 'failed'
      return [{ ...b, kind: 'tool.completed', id, turnId, tool, input, status, output }]
    }
    case 'subAgentActivity': {
      if (!completed) return []
      const kind = String(item.kind)
      const who = String(item.agentPath || item.agentThreadId || 'subagent')
      return [
        {
          ...b,
          kind: 'notice',
          level: kind === 'interrupted' ? 'warning' : 'info',
          message: `Subagent ${who} ${kind}`,
          turnId,
        },
      ]
    }
    // Other items (plan, hookPrompt, image views, …) are not
    // reachable with Bridge's lockdown but must stay visible if they appear.
    default:
      return completed ? [{ ...b, kind: 'item.unsupported', turnId, itemType: item.type, ...(id ? { id } : {}) }] : []
  }
}
