// Tools whose rows hold something the reader answers or must see. Such a row
// stands on its own: never inside a tool burst, never folded into the steps.
import type { ChatBlock, ChatRow } from './chat-row.js'
import { stripMcpPrefix } from '../session/mcp-tool-name.js'

const READER_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode', 'ShowWidget'])

export function isReaderTool(block: ChatBlock): boolean {
  return block.type === 'tool_use' && READER_TOOLS.has(stripMcpPrefix(block.name ?? ''))
}

export function hasReaderTool(entry: ChatRow): boolean {
  const content = entry.message?.content
  return Array.isArray(content) && (content as ChatBlock[]).some(isReaderTool)
}
