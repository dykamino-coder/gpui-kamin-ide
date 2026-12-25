import type { JsonlEntryData } from '../../types/jsonl'

/** Drawn as the assistant's: its words and its groups of tool calls. */
export const isAssistantRow = (entry: JsonlEntryData): boolean => entry.type === 'assistant' || entry.type === 'tool_group'

/** `rows` cut where the assistant's begin and end. A run of them stands in one
 *  `asst-merge-container`, which gives them the gutter; any other row is alone. */
export function assistantRuns(rows: readonly JsonlEntryData[]): Array<{ from: number; to: number; assistant: boolean }> {
  const runs: ReturnType<typeof assistantRuns> = []
  rows.forEach((entry, index) => {
    const assistant = isAssistantRow(entry)
    const last = runs.at(-1)
    if (assistant && last?.assistant) last.to = index + 1
    else runs.push({ from: index, to: index + 1, assistant })
  })
  return runs
}
