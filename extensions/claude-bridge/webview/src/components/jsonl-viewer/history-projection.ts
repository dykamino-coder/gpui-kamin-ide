import { useLayoutEffect, useMemo, useRef } from 'preact/hooks'
import { rowKey } from './scroll-anchor'
import type { JsonlEntryData } from '../../types/jsonl'
import type { CompactSegment } from '../../signals/all-segments'
import { getRenderModel } from './derived-cache'
import { displayRows, type DisplayRows } from './display-rows'
import { turnBoundaryContext } from './turn-boundary-context'
import { foldHolding } from './turn-steps'
import { setShownFolds } from '../../signals/turn-steps'

// While reading, grow the fetch range with the live tail. Keep only keys
// and indices, never the old entries or their rendered DOM.
interface ReadingStart {
  scope: string
  segment: string | null
  index: number
  key: string
}

/** Lets a jump to a row open the fold that holds it. */
export function useShownFolds(folds: DisplayRows['folds']): void {
  useLayoutEffect(() => setShownFolds((uuid) => foldHolding(folds, uuid)), [folds])
}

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
  readingScope: string | null,
  archivedEnd?: string,
) {
  const retained = useRef<ReadingStart | null>(null)
  const prefix = useMemo(() => {
    const held = retained.current?.scope === readingScope ? retained.current : null
    const through = held?.segment
      ? segs.findIndex((s) => entries[s.from] && rowKey(entries[s.from]) === held.segment)
      : -1
    const pages: { rows: JsonlEntryData[]; toTs: string }[] = []
    let count = live.rows.length
    let first = selected
    const folds = new Map(live.folds)
    while (first > 0 && (count < cap || (through >= 0 && first > through))) {
      first--
      const model = getRenderModel(tab, entries, segs, first, version)
      const page = displayRows(model, entries, undefined, false, { ...turnBoundaryContext(tab), showSystemLines: live.showSystemLines })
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
    const projected = offset ? rows.concat(live.rows) : live.rows
    let index = Math.max(0, projected.length - cap)
    if (held) {
      // Normally an append leaves the start at the same index. Look it
      // up again only on a prepend, regrouping or store trim.
      const found =
        projected[held.index] && rowKey(projected[held.index]) === held.key
          ? held.index
          : projected.findIndex((row) => rowKey(row) === held.key)
      if (found >= 0) index = Math.min(index, found)
    }
    const key = projected[index] && rowKey(projected[index])
    const segment = entries[segs[first]?.from ?? 0]
    const start =
      readingScope && key ? { scope: readingScope, segment: segment ? rowKey(segment) : null, index, key } : null
    return { first, offset, ends, folds, rows: projected, start, cap: Math.max(cap, projected.length - index) }
  }, [tab, version, segs, selected, live, cap, readingScope])
  useLayoutEffect(() => {
    retained.current = prefix.start
  }, [prefix])
  if (prefix.offset) {
    for (const [, i] of live.streams) prefix.rows[prefix.offset + i] = live.rows[i]!
  }
  const lastEnd = segs[selected]?.ts ?? archivedEnd ?? ''
  return {
    rows: prefix.rows,
    cap: prefix.cap,
    folds: prefix.folds,
    earlier: prefix.first > 0,
    endOf: (row: JsonlEntryData) => prefix.ends.get(row) ?? lastEnd,
  }
}
