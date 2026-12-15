import { computed } from '@preact/signals'
import { activeTabId } from './tabs'
import { jsonlEntriesByTab, getJsonlStructureVersion } from './jsonl'
import { unchangedPrefix } from './jsonl-structure'
import { segmentIndexByTab, activeSegmentTsByTab, segCache, type CompactSegment } from './all-segments'
import { isToolResultEntry } from '../components/jsonl-viewer/utils'
import {
  entryIsVisible, groupChatSegment, isApiErrorEntry, isInterruptUserEntry, isSkippedUserEntry,
} from '../components/jsonl-viewer/prepare-jsonl-entries'
import type { JsonlEntryData } from '../types/jsonl'

export { activeSegmentTsByTab }

// Compact-segment tab state. Lifted out of JsonlViewer so the
// "Conversations" tab strip can be rendered up next to ChatHeader
// instead of inside the scrolling chat panel — keeps the active
// segment indicator always visible without `position: sticky`
// inside an overflow:auto container.

// Tab counts omit retry rows and tool results, which belong to their calls.
// Use the viewer's own grouping, notification and visibility rules.
function countVisibleBubbles(slice: JsonlEntryData[]): number {
  const ctx = { toolResults: undefined, isLatestSegment: false, chainUuids: null }
  let count = 0
  for (const e of groupChatSegment(slice)) {
    if (isApiErrorEntry(e) || isInterruptUserEntry(e) || isSkippedUserEntry(e)) continue
    if (e.type === 'user' && isToolResultEntry(e)) continue
    if (entryIsVisible(e, ctx)) count++
  }
  return count
}

/** Empty until the first compact boundary. A late answer can change an old
 *  count without moving any boundary, so reuse only a proven store prefix. */
export const compactSegments = computed<CompactSegment[]>(() => {
  const id = activeTabId.value
  if (!id) return []
  const entries = jsonlEntriesByTab.value.get(id)
  if (!entries?.length) return []
  const version = getJsonlStructureVersion(id)
  const hit = segCache.get(id)
  if (hit?.version === version) return hit.segs

  const preserved = hit ? unchangedPrefix(id, hit.version) : 0
  const previousTail = hit?.segs.at(-1)
  const extend = previousTail && preserved > previousTail.from
  const segs = extend ? hit!.segs.slice(0, -1) : []
  let from = extend ? previousTail.from : 0
  // Before the first compaction a normal append only scans new entries.
  const start = hit && preserved >= hit.length ? hit.length : extend ? from + 1 : 0
  for (let i = start; i < entries.length; i++) {
    const e = entries[i]!
    if (e.type !== 'system' || e.subtype !== 'compact_boundary') continue
    segs.push({ from, to: i, ts: e.timestamp, visibleCount: countVisibleBubbles(entries.slice(from, i)) })
    from = i
  }
  if (segs.length) {
    segs.push({ from, to: entries.length, visibleCount: countVisibleBubbles(entries.slice(from)) })
  }
  segCache.delete(id)
  segCache.set(id, { version, length: entries.length, segs })
  if (segCache.size > 8) segCache.delete(segCache.keys().next().value!)
  return segs
})

export const activeSegmentIdx = computed<number>(() => {
  const id = activeTabId.value
  const segs = compactSegments.value
  if (!id || segs.length === 0) return 0
  const ts = activeSegmentTsByTab.value.get(id)
  if (ts !== undefined) {
    const i = segs.findIndex((s) => s.ts === ts)
    if (i >= 0) return i // still present → honour the user's pick
    // Its boundary is gone (compaction rewrote the file) — fall through to the
    // latest rather than showing an arbitrary neighbour.
  }
  return segs.length - 1 // default: the newest conversation, always
})

// ── Full segment index (mirror index when loaded, else resident window) ─────
// The strip renders THIS. `fromTs`/`toTs` are the TIMESTAMP range for loadSegment
// (empty toTs = to the newest); `residentIdx` maps back into `compactSegments`
// for the in-window pick path. `count` is the segment's record count.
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

  // No mirror index yet (first moment before it loads) → resident view. Its
  // `visibleCount` is bubbles, not raw records, but it's all we have until the
  // index lands, and it's correct for the live window.
  if (!index || index.boundaries.length === 0) {
    return resident.map((s, i) => ({
      key: s.ts ?? `r${i}`, ts: s.ts, fromTs: '', toTs: '',
      count: s.visibleCount, resident: true,
      isLatest: i === resident.length - 1, residentIdx: i,
    }))
  }

  // The mirror index — CHRONOLOGICAL by timestamp (the only reliable axis; the
  // mirror's byte offsets reset per file across resumes) with per-segment record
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
