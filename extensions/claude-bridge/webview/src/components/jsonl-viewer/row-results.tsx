import type { JSX } from 'preact'
import { useRef } from 'preact/hooks'
import type { ToolResultMap } from '@kamin/bridge-client/chat-view'
import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'

/** Take the results of the calls in `entry`, and in the rows it holds. */
function collect(entry: JsonlEntryData, results: ToolResultMap, own: ToolResultMap): void {
  const content = entry.message?.content
  if (Array.isArray(content)) {
    for (const block of content as (ContentBlock | null)[]) {
      const id = block?.type === 'tool_result' ? block.tool_use_id : block?.id
      const result = id ? results.get(id) : undefined
      if (result) own.set(id!, result)
    }
  }
  const { _groupEntries, _stepEntries } = entry as { _groupEntries?: JsonlEntryData[]; _stepEntries?: JsonlEntryData[] }
  const rows = _groupEntries ?? _stepEntries
  if (rows) for (const row of rows) collect(row, results, own)
}

/** The results `entry` shows: `last` itself while none of them changed. */
export function ownResults(entry: JsonlEntryData | JsonlEntryData[], results: ToolResultMap, last?: ToolResultMap): ToolResultMap {
  const own: ToolResultMap = new Map()
  if (Array.isArray(entry)) {
    for (const row of entry) collect(row, results, own)
  } else collect(entry, results, own)
  if (last?.size !== own.size) return own
  for (const [id, result] of own) if (last.get(id) !== result) return own
  return last
}

/** Draws a row with its own results. The chat's result map grows in place, and
 *  a row that reads a signal is redrawn only for a prop that is a new object
 *  (@preact/signals). So a row gets a new map exactly when a result of one of
 *  its calls arrives or changes, and the other rows are left alone. */
export function RowResults({ entry, results, children }: {
  entry: JsonlEntryData
  results?: ToolResultMap
  children: (own?: ToolResultMap) => JSX.Element
}): JSX.Element {
  const last = useRef<ToolResultMap | undefined>(undefined)
  last.current = results && ownResults(entry, results, last.current)
  return children(last.current)
}
