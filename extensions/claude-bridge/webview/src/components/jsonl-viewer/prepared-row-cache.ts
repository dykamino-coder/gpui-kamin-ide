import type { JsonlEntryData } from '../../types/jsonl'
import type { ToolResult, ToolResultMap } from '../../lib/tool-result-cache'

export interface PreparedRow<T> {
  entry: JsonlEntryData
  draw: T
  version: string
  results: ToolResultMap | undefined
  dependencies: Map<string, ToolResult | undefined>
}

function dependencies(entry: JsonlEntryData, results: ToolResultMap | undefined,
  found = new Map<string, ToolResult | undefined>()) {
  const content = entry.message?.content
  if (Array.isArray(content)) for (const block of content) {
    const id = block.type === 'tool_use' ? block.id : block.type === 'tool_result' ? block.tool_use_id : undefined
    if (id) found.set(id, results?.get(id))
  }
  const folded = entry as JsonlEntryData & { _stepEntries?: JsonlEntryData[]; live?: { entries: JsonlEntryData[] } }
  for (const child of entry._groupEntries ?? folded._stepEntries ?? folded.live?.entries ?? []) {
    dependencies(child, results, found)
  }
  return found
}

export function cachedRow<T>(previous: PreparedRow<T> | undefined, entry: JsonlEntryData,
  results: ToolResultMap | undefined, version: string, prepare: () => T): PreparedRow<T> {
  if (previous?.entry === entry) {
    if (previous.version === version && previous.results === results) return previous
    // A result revision belongs to the entire segment, not every visible row.
    // Keep settled prose and unrelated calls mounted when another tool finishes.
    if ((!previous.dependencies.size || previous.results === results) &&
      [...previous.dependencies].every(([id, result]) => results?.get(id) === result)) {
      return { ...previous, version, results }
    }
  }
  return { entry, draw: prepare(), version, results, dependencies: dependencies(entry, results) }
}
