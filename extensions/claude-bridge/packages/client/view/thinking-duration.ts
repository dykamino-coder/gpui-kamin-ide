import { assistantBlocks } from '../session/assistant-parts.js'
import type { ChatBlock, ChatRow } from './chat-row.js'

/** The row's content, its thinking blocks carrying the row's
 *  `thinkingDurationMs`: only the thinking row has it, so a bubble merged from
 *  several rows would otherwise lose it to the last row's fields. Copies the
 *  blocks it changes, never mutates the store. */
export function contentWithThinkingDuration(entry: ChatRow): ChatBlock[] {
  const content = assistantBlocks(entry) as ChatBlock[]
  const ms = entry.thinkingDurationMs
  if (ms === undefined && entry.thinkingExpanded === undefined) return content
  return content.map(block => block?.type === 'thinking'
    ? { ...block, durationMs: block.durationMs ?? ms, thinkingExpanded: entry.thinkingExpanded }
    : block)
}
