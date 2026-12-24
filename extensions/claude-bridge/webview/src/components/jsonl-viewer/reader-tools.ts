// Tools whose rows hold something the reader answers or must see. Such a row
// stands on its own: never inside a tool burst, never folded into the steps.
import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'
import { stripMcpPrefix } from '../../lib/mcp-tool-name'

const READER_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode', 'ShowWidget'])

export function isReaderTool(block: ContentBlock): boolean {
  return block.type === 'tool_use' && READER_TOOLS.has(stripMcpPrefix(block.name ?? ''))
}

export function hasReaderTool(entry: JsonlEntryData): boolean {
  const content = entry.message?.content
  return Array.isArray(content) && (content as ContentBlock[]).some(isReaderTool)
}
