// The rows the plan and the todo list are read from.
import { stripMcpPrefix } from '../../session/mcp-tool-name.js'
import type { ChatBlock, ChatRow } from '../chat-row.js'

const TASK_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TodoWrite'])
const CREATED = /Task #(\S+?) created successfully/

/** The CLI can put a notice before the confirmation or media after it.
 * Match one block at a time so we never join a whole tool response. */
export function taskCreation(content: ChatBlock['content']): RegExpExecArray | null {
  if (typeof content === 'string') return CREATED.exec(content)
  if (Array.isArray(content)) {
    for (const block of content) {
      if (typeof block?.text !== 'string') continue
      const match = CREATED.exec(block.text)
      if (match) return match
    }
  }
  return null
}

/** The plan and todos need only their calls, task confirmations and
 * rejected call ids. A single row can also carry unrelated agents, file
 * contents and images that would otherwise stay alive with them.
 * `failures`: the rejected calls so far. A later batch may correct one, so keep
 * the set between the batches of a chat. */
export function projectTaskRows(rows: readonly ChatRow[], failures = new Set<string>()): ChatRow[] {
  const kept: ChatRow[] = []
  for (const row of rows) {
    const blocks = row.message?.content
    if (!row.message || !Array.isArray(blocks)) continue
    const content: ChatBlock[] = []
    for (const block of blocks) {
      if (row.type === 'assistant' && block?.type === 'tool_use' &&
          TASK_TOOLS.has(stripMcpPrefix(String(block.name ?? '')))) {
        content.push(block)
      } else if (row.type === 'user' && block?.type === 'tool_result' && block.tool_use_id) {
        const tool_use_id = block.tool_use_id
        if (block.is_error === true) {
          failures.add(tool_use_id)
          content.push({ type: 'tool_result', tool_use_id, is_error: true })
        } else {
          const match = taskCreation(block.content)
          // Copy the short match so a sliced string cannot pin a large source.
          const correction = failures.delete(tool_use_id)
          if (!match) {
            if (correction) content.push({ type: 'tool_result', tool_use_id })
            continue
          }
          const text = match[0]
          const copy = text.length < 256 && match.input.length > 4096 ? Array.from(text).join('') : text
          content.push({ type: 'tool_result', tool_use_id, content: copy })
        }
      }
    }
    if (content.length) {
      const { toolUseResult: _drop, ...rest } = row
      kept.push({ ...rest, message: { ...row.message, content } })
    }
  }
  return kept
}
