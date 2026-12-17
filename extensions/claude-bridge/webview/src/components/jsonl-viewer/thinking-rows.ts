import type { JsonlEntryData } from '../../types/jsonl'

const splitRows = new WeakMap<JsonlEntryData, JsonlEntryData[]>()
const summaryOnly = new WeakSet<JsonlEntryData>()

/** A journal message may contain both its reasoning and its final answer.
 * Count its reasoning as work while keeping the original thinking fold and
 * answer together. The accounting row must not render a duplicate thought. */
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
        entry,
      ]
      summaryOnly.add(rows[0]!)
      splitRows.set(entry, rows)
    }
    return rows
  })
  return changed ? out : entries
}

/** Mixed-message reasoning is already expandable beside its answer. */
export function visibleStepEntries(entries: JsonlEntryData[]): JsonlEntryData[] {
  return entries.filter(entry => !summaryOnly.has(entry))
}
