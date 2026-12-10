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

/** Tool calls whose input a panel reads (plan, todos, agent tree). */
const INPUT_TOOLS = new Set(['Agent', 'Task', 'TaskCreate', 'TaskUpdate', 'TodoWrite', 'TeamCreate', 'TeamDelete', 'SendMessage'])
/** Text a tools panel reads in a user record or a tool result. */
const MARKERS = /Task #|\bname:|\bagent_id:|\bagentId:|Async agent launched|receive instructions via mailbox|<task-notification>|<teammate-message/

type Block = { type?: string; name?: unknown; input?: unknown; content?: unknown; text?: unknown; [key: string]: unknown }
type Entry = { type?: string; message?: { content?: unknown; [key: string]: unknown }; toolUseResult?: unknown; [key: string]: unknown }

const bareName = (name: unknown): string => String(name ?? '').replace(/^mcp__.+?__/, '')

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((b: Block) => (typeof b?.text === 'string' ? b.text : '')).join('\n')
}

function assistant(entry: Entry, content: Block[]): Entry | undefined {
  const calls = content.filter((b) => b?.type === 'tool_use')
  if (!calls.length) return undefined
  const slim = calls.map((b) => (INPUT_TOOLS.has(bareName(b.name)) ? b : { ...b, input: {} }))
  return { ...entry, message: { ...entry.message, content: slim } }
}

function user(entry: Entry, content: unknown): Entry | undefined {
  if (typeof content === 'string') return MARKERS.test(content) ? entry : undefined
  if (!Array.isArray(content)) return undefined
  const kept: Block[] = []
  for (const b of content as Block[]) {
    if (b?.type === 'tool_result') {
      const { content: result, ...rest } = b
      kept.push(MARKERS.test(textOf(result)) ? b : rest)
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
