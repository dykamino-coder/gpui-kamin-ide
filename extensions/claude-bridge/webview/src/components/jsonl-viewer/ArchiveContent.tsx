import { useLayoutEffect, useMemo, useRef } from 'preact/hooks'
import { type ToolResultMap, archiveModel, displayRows } from '@kamin/bridge-client/chat-view'
import { turnBoundaryContext } from './turn-boundary-context'
import { segmentIndexByTab } from '../../signals/all-segments'
import { displaySegments, leftRows } from '../../signals/compact-segments'
import { showSystemLines } from '../../signals/turn-steps'
import type { JsonlEntryData } from '../../types/jsonl'
import { assistantRuns } from './assistant-runs'
import { JsonlEntry } from './JsonlEntry'
import { rowKey } from './scroll-anchor'
import { ownResults } from './row-results'
import { useDrawnRows } from './drawn-rows'
import styles from './JsonlViewer.module.css'

type Props = {
  results?: ToolResultMap
  tab: string
  entries: JsonlEntryData[]
  /** Every row is drawn and the page shows them all. */
  ready: boolean
  /** The reader is below this page: its last rows are drawn first. */
  above: boolean
  cursor: number
  onDrawn: (cursor: number) => void
}

/** One user row may answer several calls. Only the unpaired blocks belong
 * in its standalone rendering. Keep whole rows intact for the usual fold. */
function standaloneBlocks(entry: JsonlEntryData, tools: ToolResultMap): JsonlEntryData {
  const blocks = entry.message?.content
  if (entry.type !== 'user' || !Array.isArray(blocks) || !tools.size) return entry
  const content = blocks.filter(block => block.type !== 'tool_result' || !block.tool_use_id || !tools.has(block.tool_use_id))
  if (content.length === blocks.length || !content.some(block => block.type === 'tool_result')) return entry
  return { ...entry, message: { ...entry.message!, content } }
}

/** The rows of one archived page. A page is many screens tall, so its rows are
 *  drawn over several frames; the page keeps its old height until the last one. */
export function ArchiveContent({ tab, entries, results, cursor, ready, above, onDrawn }: Props) {
  const segments = displaySegments.value
  const endOf = (timestamp?: string) => {
    if (!timestamp || !segments.length || segments[0]?.resident) return undefined
    return segments.find((seg) => !seg.toTs || timestamp < seg.toTs)?.toTs
  }
  const inline = showSystemLines.value
  const left = segmentIndexByTab.value.get(tab)?.left
  // A tool arriving on another page must not redraw hundreds of unrelated rows.
  const previous = useRef<ToolResultMap>(new Map())
  const tools = useMemo(() => {
    if (results) previous.current = ownResults(entries, results, previous.current)
    else if (previous.current.size) previous.current = new Map()
    return previous.current
  }, [entries, results])
  const { rows, runs } = useMemo(() => {
    const projected = tools.size ? entries.map(entry => standaloneBlocks(entry, tools)) : entries
    const model = archiveModel(projected, tools, leftRows(entries, left))
    const { rows } = displayRows(model, projected, undefined, false, { ...turnBoundaryContext(tab), showSystemLines: inline })
    return { rows, runs: assistantRuns(rows) }
  }, [entries, tab, inline, left, tools])
  const drawn = useDrawnRows(ready ? 0 : rows.length)
  const complete = ready || drawn >= rows.length
  useLayoutEffect(() => {
    if (complete && !ready) onDrawn(cursor)
  }, [complete, ready])
  const from = complete || !above ? 0 : rows.length - drawn
  const to = complete ? rows.length : from + drawn
  const row = (entry: JsonlEntryData, index: number) => (
    <div
      key={rowKey(entry) ?? index}
      class={styles.liveEntry}
      data-history-end={endOf(entry.timestamp)}
      data-row-key={rowKey(entry) ?? undefined}
    >
      <JsonlEntry entry={entry} toolResults={tools} />
    </div>
  )
  return (
    <div style="flex-shrink:0">
      {runs.filter((run) => run.from < to && run.to > from).flatMap((run) => {
        const start = Math.max(run.from, from)
        const drawnNow = rows.slice(start, Math.min(run.to, to)).map((entry, index) => row(entry, start + index))
        // Named by its first row, drawn or not: more rows of the run join the same block.
        return run.assistant
          ? <div key={`run-${rowKey(rows[run.from]!) ?? run.from}`} class="asst-merge-container">{drawnNow}</div>
          : drawnNow
      })}
    </div>
  )
}
