import { useLayoutEffect, useMemo } from 'preact/hooks'
import { buildToolResultMap } from '../../lib/tool-result-cache'
import { segmentIndexByTab } from '../../signals/all-segments'
import { displaySegments, leftRows } from '../../signals/compact-segments'
import { showSystemLines } from '../../signals/turn-steps'
import type { JsonlEntryData } from '../../types/jsonl'
import { assistantRuns } from './assistant-runs'
import { archiveModel } from './derived-cache'
import { displayRows } from './display-rows'
import { JsonlEntry } from './JsonlEntry'
import { rowKey } from './scroll-anchor'
import { turnBoundaryContext } from './turn-boundary-context'
import { useDrawnRows } from './drawn-rows'
import styles from './JsonlViewer.module.css'

type Props = {
  tab: string
  entries: JsonlEntryData[]
  /** Every row is drawn and the page shows them all. */
  ready: boolean
  /** The reader is below this page: its last rows are drawn first. */
  above: boolean
  cursor: number
  onDrawn: (cursor: number) => void
}

/** The rows of one archived page. A page is many screens tall, so its rows are
 *  drawn over several frames; the page keeps its old height until the last one. */
export function ArchiveContent({ tab, entries, cursor, ready, above, onDrawn }: Props) {
  const segments = displaySegments.value
  const endOf = (timestamp?: string) => {
    if (!timestamp || !segments.length || segments[0]?.resident) return undefined
    return segments.find((seg) => !seg.toTs || timestamp < seg.toTs)?.toTs
  }
  const inline = showSystemLines.value
  const left = segmentIndexByTab.value.get(tab)?.left
  const { rows, runs, tools } = useMemo(() => {
    const tools = buildToolResultMap(entries)
    const model = archiveModel(entries, tools, leftRows(entries, left))
    const { rows } = displayRows(model, entries, undefined, false, { ...turnBoundaryContext(tab), showSystemLines: inline })
    return { rows, runs: assistantRuns(rows), tools }
  }, [entries, tab, inline, left])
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
