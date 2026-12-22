import type { JsonlEntryData } from '../../types/jsonl'
import { contentWithThinkingDuration } from './thinking-duration'

const splitRows = new WeakMap<JsonlEntryData, JsonlEntryData[]>()

/** Live prose can update in place. A step changes the structure of the tape. */
export function hasStreamSteps(row: JsonlEntryData): boolean {
  const content = row.message?.content
  return row.type === 'assistant' && Array.isArray(content) &&
    content.some(b => b.type === 'thinking' || b.type === 'redacted_thinking' || b.type === 'tool_use')
}

/** Partition after visibility/chain filtering: prose stays in the tape, while
 * reasoning and calls fold independently, in their original order. Render-only
 * keys never change the journal or its chain membership. */
export function separateThinkingRows(entries: JsonlEntryData[]): JsonlEntryData[] {
  let changed = false
  const out = entries.flatMap((entry) => {
    const content = entry.message?.content
    if (entry.type !== 'assistant' || !Array.isArray(content) || content.length < 2) return [entry]
    if (entry.__streaming !== undefined && !hasStreamSteps(entry)) return [entry]
    changed = true
    let rows = splitRows.get(entry)
    if (!rows) {
      const sources = entry.__assistantParts?.flatMap(part => contentWithThinkingDuration(part).map(() => part))
      rows = contentWithThinkingDuration(entry).map((block, index) => {
        const source = sources?.[index] ?? entry
        const part: JsonlEntryData = {
          ...entry, uuid: `${entry.message?.id ?? entry.uuid}:part-${index}`,
          timestamp: source.timestamp, __assistantParts: undefined,
          __streamingActiveBlock: entry.__streamingActiveBlock === index ? 0 : undefined,
          message: { ...entry.message!, content: [block] },
        }
        return block.type === 'tool_use'
          ? { type: 'tool_group', uuid: `tool-group-${part.uuid}`, timestamp: part.timestamp, _groupEntries: [part] }
          : part
      })
      splitRows.set(entry, rows)
    }
    return rows
  })
  return changed ? out : entries
}
