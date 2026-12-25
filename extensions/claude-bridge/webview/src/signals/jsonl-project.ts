import type { ContentBlock, JsonlEntryData } from '../types/jsonl'
import { stripMcpPrefix } from '../lib/mcp-tool-name'

const PLAN_TODO_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TodoWrite'])
const CREATED = /Task #(\S+?) created successfully/

/** The CLI can put a notice before the confirmation or media after it.
 * Match one block at a time so we never join a whole tool response. */
export function taskCreation(content: ContentBlock['content']): RegExpExecArray | null {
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

// A later batch may correct a failed call. Keep only outstanding failure
// IDs across batches, with the same lifetime as the projected transcript.
const failuresByTab = new Map<string, Set<string>>()

export function clearTaskProjection(tabId: string): void {
  failuresByTab.delete(tabId)
}

export function projectTabTasks(tabId: string, entries: JsonlEntryData[]): JsonlEntryData[] {
  const failures = failuresByTab.get(tabId) ?? new Set<string>()
  const projected = projectPlanTodoEntries(entries, failures)
  if (failures.size) failuresByTab.set(tabId, failures)
  else clearTaskProjection(tabId)
  return projected
}

/** The plan and todos store only their calls, task confirmations and
 * rejected call ids. A single row can also carry unrelated agents, file
 * contents and images that would otherwise stay alive in every panel. */
export function projectPlanTodoEntries(entries: JsonlEntryData[], failures = new Set<string>()): JsonlEntryData[] {
  const kept: JsonlEntryData[] = []
  for (const entry of entries) {
    const blocks = entry.message?.content
    if (!entry.message || !Array.isArray(blocks)) continue
    const content: ContentBlock[] = []
    for (const block of blocks) {
      if (entry.type === 'assistant' && block?.type === 'tool_use' &&
          PLAN_TODO_TOOLS.has(stripMcpPrefix(String(block.name ?? '')))) {
        content.push(block)
      } else if (entry.type === 'user' && block?.type === 'tool_result' && block.tool_use_id) {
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
    if (content.length) kept.push({ ...entry, toolUseResult: undefined, message: { ...entry.message, content } })
  }
  return kept
}
