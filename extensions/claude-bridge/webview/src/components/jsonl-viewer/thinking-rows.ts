import type { JsonlEntryData } from '../../types/jsonl'

const splitRows = new WeakMap<JsonlEntryData, JsonlEntryData[]>()

/** A journal message may contain both its reasoning and its final answer.
 * Keep the answer outside the steps fold without discarding its reasoning. */
export function separateThinkingRows(entries: JsonlEntryData[]): JsonlEntryData[] {
  let changed = false
  const out = entries.flatMap((entry) => {
    const content = entry.message?.content
    if (entry.type !== 'assistant' || entry.__streaming !== undefined || !Array.isArray(content)) return [entry]
    if (!content.some(b => b.type === 'thinking') || !content.some(b => b.type === 'text') || content.some(b => b.type === 'tool_use')) return [entry]
    changed = true
    let rows = splitRows.get(entry)
    if (!rows) {
      rows = [
        { ...entry, uuid: `${entry.uuid}:thinking`, message: { ...entry.message!, content: content.filter(b => b.type === 'thinking') } },
        { ...entry, message: { ...entry.message!, content: content.filter(b => b.type !== 'thinking') } },
      ]
      splitRows.set(entry, rows)
    }
    return rows
  })
  return changed ? out : entries
}
