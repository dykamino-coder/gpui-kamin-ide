// What the tools panels (tool usage, plan, todos, agents, console) read of a
// transcript, computed once by the host for all of them. They render no
// message text: tool usage counts tool calls and failed results, plan and todos
// read their tool calls and the "Task #N created" result, the agent tree reads
// agent/team calls, their results' name/agent id lines, the structured agent
// result (status, type, transcript file id, totals) and teammate / task
// notifications. Before, each of the five panels got
// every transcript whole (assistant prose, thinking, file contents in tool
// results and Write inputs) and kept a slice of it.
//
// The projection must stay a superset of what those readers use: the
// webview test feeds both the full and the projected transcript to the real
// readers and compares what each panel would show.

import { messageFilePrompt } from '@kamin/bridge-submissions'
import { stripMcpPrefix } from './mcp-tool-name.js'

/** Tool calls whose input a panel reads (plan, todos, agent tree). */
const AGENT_TOOLS = new Set(['Agent', 'TeamCreate', 'TeamDelete', 'SendMessage'])
const INPUT_TOOLS = new Set([...AGENT_TOOLS, 'Task', 'TaskCreate', 'TaskUpdate', 'TodoWrite'])
/** Text a tools panel reads in a user record or a tool result. */
const MARKERS = /Task #|\bname:|\bagent_id:|\bagentId:|Async agent launched|receive instructions via mailbox|<task-notification>|<teammate-message/i

type Block = { type?: string; name?: unknown; input?: unknown; content?: unknown; text?: unknown; [key: string]: unknown }
type Entry = { type?: string; message?: { content?: unknown; [key: string]: unknown }; toolUseResult?: unknown; [key: string]: unknown }

function hasMarker(content: unknown): boolean {
  if (typeof content === 'string') return MARKERS.test(content)
  return Array.isArray(content) && content.some((b: Block) => typeof b?.text === 'string' && MARKERS.test(b.text))
}

function assistant(entry: Entry, content: Block[], agentsOnly = false): Entry | undefined {
  const calls = content.filter((b) => b?.type === 'tool_use' && (!agentsOnly || AGENT_TOOLS.has(String(b.name))))
  if (!calls.length) return undefined
  const slim = calls.map((b) => {
    const tool = stripMcpPrefix(String(b.name ?? ''))
    if (!INPUT_TOOLS.has(tool)) return { ...b, input: {} }
    if ((tool === 'Agent' || tool === 'Task') && b.input && typeof b.input === 'object') {
      const { name, description, team_name, subagent_type } = b.input as Record<string, unknown>
      return { ...b, input: { name, description, team_name, subagent_type } }
    }
    return b
  })
  return { ...entry, message: { ...entry.message, content: slim } }
}

function user(entry: Entry, content: unknown): Entry | undefined {
  if (typeof content === 'string') return MARKERS.test(content) ? entry : undefined
  if (!Array.isArray(content)) return undefined
  const kept: Block[] = []
  for (const b of content as Block[]) {
    if (b?.type === 'tool_result') {
      const { content: result, ...rest } = b
      if (!hasMarker(result)) kept.push(rest)
      else if (Array.isArray(result)) {
        // Preserve text boundaries for agent notices, never forward adjacent image bytes.
        const content = result.map((part) => typeof part?.text === 'string'
          ? { type: part.type, text: part.text } : { type: part?.type })
        kept.push({ ...rest, content })
      } else kept.push(b)
    } else if (b?.type === 'text' && typeof b.text === 'string' && MARKERS.test(b.text)) kept.push(b)
  }
  if (!kept.length) return undefined
  const result = entry.toolUseResult as Record<string, unknown> | undefined
  const stats = result && typeof result === 'object'
    ? Object.fromEntries(['status', 'agentType', 'agentId', 'totalTokens', 'totalToolUseCount', 'totalDurationMs']
      .filter((key) => key in result).map((key) => [key, result[key]]))
    : undefined
  const { toolUseResult: _drop, ...base } = entry
  return { ...base, ...(stats ? { toolUseResult: stats } : {}), message: { ...entry.message, content: kept } }
}

/** A delta cannot seed the Agents panel or replace a mirrored file request
 *  with the original message. Check both conditions in one bounded pass. */
export function needsReplayPage(records: readonly unknown[]): boolean {
  return records.some(raw => {
    const entry = raw as Entry
    const content = entry?.message?.content
    if (entry?.type !== 'assistant') return !!messageFilePrompt(raw)
    return Array.isArray(content) &&
      content.some(b => b?.type === 'tool_use' && AGENT_TOOLS.has(b.name))
  })
}

/** Keep ordering links through ordinary messages without retaining their payloads. */
export function projectAgentReplayRow(raw: unknown) {
  const entry = (raw ?? {}) as Entry
  const { uuid, parentUuid, __uuids, __streaming, timestamp, _ord, _pos } = entry
  const order = { uuid, parentUuid, __uuids, __streaming, timestamp, _ord, _pos }
  const content = entry.message?.content
  if (entry.type === 'system' && (entry.subtype === 'task_started' || entry.subtype === 'task_notification')) {
    const { type, subtype, task_type, task_id, description, status } = entry
    return { ...order, type, subtype, task_type, task_id, description, status }
  }
  // An engine switch ends the agents of the engine left; a spawn's engine says whose they are.
  if (entry.type === 'system' && entry.subtype === 'engine_switch') {
    const { type, subtype, engine, fromEngine } = entry
    return { ...order, type, subtype, engine, fromEngine }
  }
  const row = entry.type === 'assistant' && Array.isArray(content) ? assistant(entry, content, true)
    : entry.type === 'user' ? user(entry, content) : undefined
  if (!row) return { ...order, type: undefined }
  const engine = entry.type === 'assistant' && entry.engine !== undefined ? { engine: entry.engine } : {}
  return { ...order, type: row.type, ...engine, message: { content: row.message?.content }, toolUseResult: row.toolUseResult }
}

/** The part of these records a tools panel reads; records it reads nothing of
 *  are left out. Other record kinds (system, summary) are small and kept. */
export function projectForTools<T>(entries: readonly T[]): T[] {
  const out: T[] = []
  for (const raw of entries) {
    const entry = raw as Entry
    const content = entry?.message?.content
    const kept = entry?.type === 'assistant' ? (Array.isArray(content) ? assistant(entry, content as Block[]) : undefined)
      : entry?.type === 'user' ? user(entry, content)
        : entry
    if (kept) out.push(kept as T)
  }
  return out
}
