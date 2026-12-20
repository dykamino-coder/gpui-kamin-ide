import type { JsonlEntryData } from '../../types/jsonl'
import { contentWithThinkingDuration } from './thinking-duration'

const splitRows = new WeakMap<JsonlEntryData, JsonlEntryData[]>()

/** Partition after visibility/chain filtering: prose stays in the tape, while
 * reasoning and calls fold independently, in their original order. Render-only
 * keys never change the journal or its chain membership. */
export function separateThinkingRows(entries: JsonlEntryData[]): JsonlEntryData[] {
  let changed = false
  const out = entries.flatMap((entry) => {
    const content = entry.message?.content
    if (entry.type !== 'assistant' || entry.__streaming !== undefined || !Array.isArray(content) || content.length < 2) return [entry]
    changed = true
    let rows = splitRows.get(entry)
    if (!rows) {
      const sources = entry.__assistantParts?.flatMap(part => contentWithThinkingDuration(part).map(() => part))
      rows = contentWithThinkingDuration(entry).map((block, index) => {
        const source = sources?.[index] ?? entry
        const part: JsonlEntryData = {
          ...entry, uuid: `${entry.message?.id ?? entry.uuid}:part-${index}`,
          timestamp: source.timestamp, __assistantParts: undefined,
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

/** Every folded row is real content, including mixed-message reasoning. */
export function visibleStepEntries(entries: JsonlEntryData[]): JsonlEntryData[] {
  return entries
}
