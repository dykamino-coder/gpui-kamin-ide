import { computed } from '@preact/signals'
import { activeTabId } from './tabs'
import { jsonlEntriesByTab, getJsonlStructureVersion } from './jsonl'
import { unchangedPrefix } from './jsonl-structure'
import { segmentIndexByTab, activeSegmentTsByTab, segCache, type CompactSegment } from './all-segments'
import { BranchSegments } from '@kamin/bridge-client/transcript'
import { countConversationMessages } from '@kamin/bridge-contracts/conversation-messages'
import type { JsonlEntryData } from '../types/jsonl'

export { activeSegmentTsByTab }

// Compact-segment tab state. Lifted out of JsonlViewer so the
// "Conversations" tab strip can be rendered up next to ChatHeader
// instead of inside the scrolling chat panel — keeps the active
// segment indicator always visible without `position: sticky`
// inside an overflow:auto container.

const within = (at: number | undefined, ranges: readonly [number, number][]): boolean =>
  at !== undefined && ranges.some(([from, to]) => at >= from && at < to)

/** The rows of an archived page that the chat left with /rewind. */
export function leftRows(rows: readonly JsonlEntryData[], ranges: readonly [number, number][] | undefined): ReadonlySet<string> | undefined {
  return ranges && new Set(rows.flatMap((row) => row.uuid && within(row._pos, ranges) ? [row.uuid] : []))
}

const answerOf = (row: JsonlEntryData | undefined): string | undefined =>
  row?.type === 'assistant' && !row.isSidechain ? row.message?.id : undefined

/** Empty until the first compact boundary or rewind. What the chat left with
 *  /rewind splits nothing: it stays inside the segment that goes on after it,
 *  which names its rows in `left`. The rows show that when they are all here;
 *  the server's index also knows about rows this page has not loaded. */
export function compactSegmentsFor(id: string | null): CompactSegment[] {
  if (!id) return []
  const entries = jsonlEntriesByTab.value.get(id)
  if (!entries?.length) return []
  const version = getJsonlStructureVersion(id)
  const left = segmentIndexByTab.value.get(id)?.left
  const hit = segCache.get(id)
  if (hit?.version === version && hit.left === left) return hit.segs

  // A late answer can change an old count without moving any boundary, so
  // go on only from a proven store prefix. The last row can be read again when
  // it is still the same answer: with one more part, or stored after live.
  const known = hit ? unchangedPrefix(id, hit.version) : 0
  const append = !!hit && (known >= hit.length ||
    (known === hit.length - 1 && !!hit.answer && answerOf(entries[known]) === hit.answer))
  const branch = append ? hit.branch : new BranchSegments()
  for (let i = append ? Math.min(known, hit.length) : 0; i < entries.length; i++) branch.add(entries[i]!, i)

  const told = (row: JsonlEntryData): boolean => !!left && within(row._pos, left)
  const live = branch.segments.filter((segment, k) => k === 0 || !told(entries[segment.at]!))
  const anyLeft = branch.left.length > 0 || !!left?.length
  const segs = live.map((segment, k): CompactSegment => {
    const next = live[k + 1]
    const from = segment.at
    const to = next?.at ?? entries.length
    const gone = new Set<string>()
    for (let i = from; anyLeft && i < to; i++) {
      const row = entries[i]!
      if (row.uuid && (within(i, branch.left) || told(row))) gone.add(row.uuid)
    }
    const visibleCount = left?.length
      ? countConversationMessages(entries.slice(from, to).filter((row) => !row.uuid || !gone.has(row.uuid)))
      : segment.count
    return { from, to, ...(next?.ts && { ts: next.ts }), visibleCount, ...(gone.size && { left: gone }) }
  })
  const shown = segs.length > 1 || segs[0]?.left ? segs : []
  segCache.delete(id)
  segCache.set(id, { version, length: entries.length, segs: shown, branch, answer: answerOf(entries.at(-1)), left })
  if (segCache.size > 8) segCache.delete(segCache.keys().next().value!)
  return shown
}
export const compactSegments = computed(() => compactSegmentsFor(activeTabId.value))

export function segmentIndexFor(id: string | null, segs: readonly CompactSegment[]): number {
  if (!id || segs.length === 0) return 0
  const ts = activeSegmentTsByTab.value.get(id)
  if (ts !== undefined) {
    const i = segs.findIndex((s) => s.ts === ts)
    if (i >= 0) return i // still present → honour the user's pick
    // Its boundary is gone (compaction rewrote the file) — fall through to the
    // latest rather than showing an arbitrary neighbour.
  }
  return segs.length - 1
}

export const activeSegmentIdx = computed(() => segmentIndexFor(activeTabId.value, compactSegments.value))

// ── Full segment index (mirror index when loaded, else resident window) ─────
// The strip renders THIS. `fromTs`/`toTs` are the TIMESTAMP range for loadSegment
// (empty toTs = to the newest); `residentIdx` maps back into `compactSegments`
// for the in-window pick path. `count` is the segment's conversation-message count.
export interface DisplaySegment {
  key: string
  ts?: string
  fromTs: string
  toTs: string
  count?: number
  resident: boolean
  isLatest: boolean
  residentIdx: number
}

export const displaySegments = computed<DisplaySegment[]>(() => {
  const id = activeTabId.value
  const resident = compactSegments.value
  const index = id ? segmentIndexByTab.value.get(id) : undefined

  // The resident window and the server index use the same message definition.
  if (!index || index.boundaries.length === 0) {
    return resident.map((s, i) => ({
      key: s.ts ?? `r${i}`, ts: s.ts, fromTs: '', toTs: '',
      count: s.visibleCount, resident: true,
      isLatest: i === resident.length - 1, residentIdx: i,
    }))
  }

  // The mirror index — CHRONOLOGICAL by timestamp (the only reliable axis; the
  // mirror's byte offsets reset per file across resumes) with per-segment message
  // counts. counts[0] = the original pre-compaction conversation, counts[j] = the
  // segment starting at boundaries[j-1]. Each segment spans [its start ts, the
  // next boundary ts). Every non-latest segment loads from the mirror by ts (its
  // `fromTs`/`toTs`) — NOT matched back to a resident index. The resident segment
  // ts marks the boundary that ENDS a segment, while here it marks the one that
  // STARTS it, so matching by ts is off by one and would show the wrong dialog.
  const b = index.boundaries // counts and dividers share authoritative FILE order
  const counts = index.counts
  const n = b.length // n >= 1 here (empty index took the resident branch above)
  const out: DisplaySegment[] = []
  // seg 0 — the original conversation before the first compaction (no boundary).
  out.push({ key: 'seg0', ts: undefined, fromTs: '', toTs: b[0]!.ts, count: counts[0], resident: false, isLatest: false, residentIdx: -1 })
  for (let k = 0; k < n; k++) {
    const ts = b[k]!.ts
    out.push({
      key: ts, ts,
      fromTs: ts, toTs: k + 1 < n ? b[k + 1]!.ts : '', // empty = to the newest
      count: counts[k + 1],
      resident: false, isLatest: k === n - 1, residentIdx: -1,
    })
  }
  return out
})

/** User clicked a segment pill. Picking the LAST one means "follow the latest"
 *  — stored as a clear, so a later compaction keeps them on Current instead of
 *  pinning them to what just became an old conversation. */
export function setActiveSegment(idx: number): void {
  const id = activeTabId.value
  if (!id) return
  const segs = compactSegments.value
  const next = new Map(activeSegmentTsByTab.value)
  const ts = idx >= 0 && idx < segs.length - 1 ? segs[idx]?.ts : undefined
  if (ts === undefined) next.delete(id)
  else next.set(id, ts)
  activeSegmentTsByTab.value = next
}
