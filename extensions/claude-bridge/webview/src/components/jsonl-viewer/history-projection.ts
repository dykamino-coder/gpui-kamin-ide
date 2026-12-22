import { useMemo } from 'preact/hooks'
import type { JsonlEntryData } from '../../types/jsonl'
import type { CompactSegment } from '../../signals/all-segments'
import { getRenderModel } from './derived-cache'
import { displayRows, type DisplayRows } from './display-rows'
import { turnBoundaryContext } from './turn-boundary-context'

/** Each compact keeps its own chain and tool grouping. Prepend enough older
 * projections for this viewport without moving the live conversation pin. */
export function useHistoryProjection(
  tab: string,
  entries: JsonlEntryData[],
  segs: CompactSegment[],
  selected: number,
  version: number,
  live: DisplayRows,
  cap: number,
  archivedEnd?: string,
) {
  const prefix = useMemo(() => {
    const pages: { rows: JsonlEntryData[]; toTs: string }[] = []
    let count = live.rows.length
    let first = selected
    const folds = new Map(live.folds)
    while (first > 0 && count < cap) {
      first--
      const model = getRenderModel(tab, entries, segs, first, version)
      const page = displayRows(model, entries, undefined, live.hideSys, false, turnBoundaryContext(tab))
      pages.push({ rows: page.rows, toTs: segs[first]?.ts ?? '' })
      count += page.rows.length
      for (const [key, fold] of page.folds) folds.set(key, fold)
    }
    const rows: JsonlEntryData[] = []
    const ends = new WeakMap<JsonlEntryData, string>()
    for (const page of pages.reverse()) {
      for (const row of page.rows) {
        rows.push(row)
        ends.set(row, page.toTs)
      }
    }
    const offset = rows.length
    return { first, offset, ends, folds, rows: offset ? rows.concat(live.rows) : live.rows }
  }, [tab, version, segs, selected, live, cap])
  if (prefix.offset) {
    for (const [, i] of live.streams) prefix.rows[prefix.offset + i] = live.rows[i]!
  }
  const lastEnd = segs[selected]?.ts ?? archivedEnd ?? ''
  return {
    rows: prefix.rows,
    folds: prefix.folds,
    earlier: prefix.first > 0,
    endOf: (row: JsonlEntryData) => prefix.ends.get(row) ?? lastEnd,
  }
}
