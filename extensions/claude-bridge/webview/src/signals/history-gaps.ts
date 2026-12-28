//! Unread byte ranges between resident runs of one transcript. No row references.
import type { JsonlEntryData as Row } from '../types/jsonl'

const histories = new Map<string, string>()
export interface HistoryGap {
  tab: string
  /** Last held record before this gap. */
  after: number
  /** Exclusive end of that record, or the first possible byte after its start. */
  lower: number
  before: number
}
const gaps = new Map<string, HistoryGap[]>()
const markers = new WeakMap<Row, HistoryGap>()
export const gapOf = (row: Row) => markers.get(row)
export const historyOf = (tab: string) => histories.get(tab)
export const nameHistory = (tab: string, id: string) => histories.set(tab, id)

export function forgetHistory(tab: string): void {
  histories.delete(tab)
  gaps.delete(tab)
}

export function trimGaps(tab: string, rows: readonly Row[]): void {
  const all = gaps.get(tab)
  if (!all) return
  const start = rows.find(row => row._pos !== undefined)?._pos ?? Infinity
  const kept = all.filter(gap => gap.after >= start)
  if (kept.length) gaps.set(tab, kept)
  else gaps.delete(tab)
}

/** If the hard ceiling would drop the reader, release a distant run instead.
 * Its neighbours are still resident, so it is another pageable interval. */
export function keepReadingPlace(tab: string, rows: readonly Row[], keep: number, anchor: string): Row[] | undefined {
  const all = gaps.get(tab)
  if (!all) return
  const cut = Math.floor(keep / 2)
  const resume = cut + rows.length - keep
  const left = rows[cut - 1]
  const before = rows[resume]?._pos
  if (left?._pos === undefined || before === undefined || before <= left._pos) return
  const after = left._pos
  const lower = left._posEnd ?? after + 1
  if (lower >= before) return
  const key = anchor.replace(/^steps-/, '').replace(/^tool-group-/, '').replace(/:part-\d+$/, '')
  const nearStart = rows.slice(0, rows.length - keep).some(row =>
    row.uuid === key || row.message?.id === key || 'gap:' + row._pos === key)
  if (!nearStart) return
  gaps.set(tab, [
    ...all.filter(gap => gap.after < after),
    { tab, after, lower, before },
    ...all.filter(gap => gap.after >= before),
  ])
  return rows.slice(0, cut).concat(rows.slice(resume))
}

/** Both runs belong to the same file. A forward jump may skip any number of
 * records, including none when the new tail starts at the next byte. */
export function continuesAfter(tab: string, held: readonly Row[], tail: readonly Row[]): boolean {
  let last: Row | undefined
  for (const row of held) {
    if (row._pos !== undefined && row._pos > (last?._pos ?? -1)) last = row
  }
  if (!last || last._pos === undefined) return false
  let before = Infinity
  for (const row of tail) if (row._pos !== undefined) before = Math.min(before, row._pos)
  if (!Number.isSafeInteger(before) || before < endOf(last)) return false
  openGap(tab, last, before)
  return true
}

const endOf = (row: Row) => row._posEnd ?? row._pos! + 1

/** The records from the end of the held `last` to `before` were never sent. */
function openGap(tab: string, last: Row, before: number): void {
  const after = last._pos!
  const lower = endOf(last)
  if (before <= lower) return
  const others = (gaps.get(tab) ?? []).filter(gap => gap.after !== after)
  gaps.set(tab, [...others, { tab, after, lower, before }].sort((a, b) => a.after - b.after))
}

/** The rows among `rows` a run of the transcript starts with and the tab has not. */
export function newRuns(held: readonly Row[], rows: readonly Row[]): Row[] {
  const starts = rows.filter(row => row._since !== undefined && row._pos !== undefined)
  return starts.length ? starts.filter(row => !held.some(other => other._pos === row._pos)) : starts
}

/** A run does not always go on from the rows held before it: the connection was
 *  away while more was written than the newest page of the server holds. */
export function markMissed(tab: string, rows: readonly Row[], runs: readonly Row[]): void {
  for (const run of runs) {
    let last: Row | undefined
    for (const row of rows) {
      if (row._pos !== undefined && row._pos < run._pos! && row._pos > (last?._pos ?? -1)) last = row
    }
    if (last) openGap(tab, last, run._since!)
  }
}

export function currentGap(gap: HistoryGap): boolean {
  return !!gaps.get(gap.tab)?.includes(gap)
}

/** The connection came back: what was asked over the old one gets no answer, and
 *  a page that was refused may be there now. Every gap on the screen asks again. */
export function renewGaps(tab: string): void {
  const all = gaps.get(tab)
  if (all) gaps.set(tab, all.map(gap => ({ ...gap })))
}

/** A moving cursor replaces the request's identity, so late answers do nothing. */
export function advanceGap(gap: HistoryGap, next: number): void {
  const all = gaps.get(gap.tab)
  if (!all) return
  const i = all.indexOf(gap)
  if (i < 0) return
  if (next > gap.lower) all[i] = { ...gap, before: next }
  else all.splice(i, 1)
  if (!all.length) gaps.delete(gap.tab)
}

/** The records from `gap.lower` to `lower` are held now, the last of them at `after`. */
export function passGap(gap: HistoryGap, after: number, lower: number): void {
  const all = gaps.get(gap.tab)
  const i = all?.indexOf(gap) ?? -1
  if (!all || i < 0) return
  if (lower < gap.before) all[i] = { ...gap, after, lower }
  else all.splice(i, 1)
  if (!all.length) gaps.delete(gap.tab)
}

/** Insert before grouping so a tool run or a fold cannot straddle unread rows.
 *  The row before a gap may have become a part of an earlier one: the gap then
 *  stands before the first row behind it. */
export function withGaps(tab: string, rows: Row[]): Row[] {
  const all = gaps.get(tab)
  if (!all || !rows.length) return rows
  let i = 0
  let last: number | undefined
  const result: Row[] = []
  const mark = (gap: HistoryGap) => {
    const marker = { type: 'history_gap', uuid: 'gap:' + gap.after }
    markers.set(marker, gap)
    result.push(marker)
  }
  for (const row of rows) {
    const pos = row._pos
    if (pos !== undefined) {
      for (; all[i] && all[i]!.after < pos; i++) if (last !== undefined) mark(all[i]!)
      last = pos
    }
    result.push(row)
    if (all[i] && all[i]!.after === pos) mark(all[i++]!)
  }
  return result
}
