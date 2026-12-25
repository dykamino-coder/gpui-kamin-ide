import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'
import type { ToolResultMap } from '../../lib/tool-result-cache'
import { isReaderTool } from './reader-tools'
import { blocks, isPromptRow, toolUses } from './turn-step-rows'
import { prettyToolName } from './utils'

function progress(block: ContentBlock): boolean {
  return block.type === 'thinking' || (block.type === 'tool_use' && !isReaderTool(block))
}

/** Only the provisional frame is projected. Keep indices in the source frame
 * untouched for the next delta; committed reasoning and calls use normal folds. */
export function liveContent(row: JsonlEntryData): JsonlEntryData | null {
  if (!row.__streaming || row.type !== 'assistant' || row.isApiErrorMessage) return row
  const source = blocks(row)
  if (!source.some(progress)) return row
  const content = source.filter(b => !progress(b))
  if (!content.length) return null
  const cursor = row.__streamingActiveBlock
  const index = cursor === undefined ? -1 : content.indexOf(source[cursor]!)
  return { ...row, __streamingActiveBlock: index < 0 ? undefined : index, message: { ...row.message!, content } }
}

/** Read the last engine activity in the current segment only. A queued
 * submission isn't a turn boundary and a result closes its own call only. */
export function currentActivity(rows: JsonlEntryData[], results?: ToolResultMap): { label?: string; preview?: string } {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    if (row.submissionId || row.isSidechain) continue
    if (isPromptRow(row)) break
    if (row.type !== 'assistant' && row.type !== 'tool_group') continue
    const content = blocks(row)
    const last = content[row.__streamingActiveBlock ?? content.length - 1]
    if (row.__streaming && last?.type === 'thinking') return { label: 'Thinking', preview: last.thinking }
    if (row.__streaming && (last?.type === 'text' || typeof row.message?.content === 'string')) return { label: 'Writing' }
    const call = toolUses(row).reverse().find(b => !b.id || !results?.has(b.id))
    if (call) {
      const name = prettyToolName(call.name ?? 'tool')
      return { label: row.__streaming || call.input?.__streaming ? `Preparing arguments · ${name}` : `Calling ${name}` }
    }
    break
  }
  return {}
}
