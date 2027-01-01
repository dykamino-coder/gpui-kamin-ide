// Per-tab cache of the WHOLE chat render model — the heavy merge/group/chain +
// tool-result map PLUS the visibility pass (interrupt/skip flags,
// chain-membership filter). WHY a cache keyed on a STRUCTURE version:
//
// A live session fires ~30 streaming text deltas/sec. Each used to reassign the
// entries signal with a fresh array ref, and this whole pipeline re-ran over the
// ENTIRE active compact segment every time — on a 13k-entry session that O(segment)
// recompute per frame stalled the shared renderer thread for minutes while the
// underlying JSONL kept advancing (the huge-session "chat froze mid-answer" bug).
//
// Key insight: a streaming TEXT delta changes NOTHING structural — same entries,
// same order, same message.ids, same tool results, same chain. Only a streaming
// stub's text grows. So the entire model is INVARIANT across a text delta; only
// the live stub OBJECTS need re-pointing (the per-rAF flush clones them). We key
// the cache on a per-tab `structureVersion` (the store bumps it only on a
// real shape change — add/remove/reorder/merge). While it's unchanged, a stream
// flush reuses the cached model and patches only the indexed live rows.
// A structural change (a few times/sec at most — batch append) recomputes fully.
//
// Correctness rests on: (1) committed entries are immutable (only stubs mutate,
// in place, text-only); (2) every structural mutation bumps the version
// (the store's part); (3) the stub patch is provably identical to a full
// recompute when structure is unchanged.

import { showInterrupted } from './interrupted-preview.js'
import type { ChatRow } from './chat-row.js'
import { branchView } from '../session/active-branch.js'
import { ToolResults, type PrependedSince, type ToolResultMap } from './tool-results.js'
import {
  groupChatSegment,
  buildInterruptSkipFlags,
  replacedStops,
  entryIsVisible,
  isInterruptUserEntry,
  isSkippedUserEntry,
  type CompactSegmentRange,
} from './visible-rows.js'
import { isWorkStop, workPauses, type WorkPauses } from './turn-work-pauses.js'

export interface RenderModel {
  /** Full merged/grouped active-segment list (pre-visibility). */
  merged: ChatRow[]
  /** tool_use_id → result, over full history. */
  toolResults: ToolResultMap | undefined
  /** Merged list after the visibility + interrupt/skip pass — what the viewer
   *  windows (renderCap) and mounts. */
  visibleMerged: ChatRow[]
  /** Number of drawable system/status rows in `visibleMerged` hidden by the toggle. */
  /** Timing survives invisible CLI interruption markers, without prompt badges. */
  workPauses?: WorkPauses
  /** vnode-cache invalidation key: tool-result revision + interrupt/skip counts. */
  ver: string
}

interface CacheEntry {
  structureVersion: number
  segFrom: number | undefined
  segTo: number | undefined
  left: ReadonlySet<string> | undefined
  model: RenderModel
  streams: StreamPosition[] | undefined
}

// Keyed by `${tabId}:${segIdx}` so flipping between a session's compact-segment
// tabs is ALSO cached (each segment's model is structurally stable once past) —
// not just alternating whole sessions. Map insertion order → cheap LRU (delete+
// set on hit moves to newest). Bounded across a few tabs × a few segments each.
const MAX_ENTRIES = 8
// The result cache owns each tab's result set. A segment must not keep an
// evicted set alive or return it after the tab gets a fresh one.
type SegmentSlot = WeakMap<ReturnType<ToolResults['get']>, CacheEntry>
const keyOf = (tabId: string, segIdx: number): string => `${tabId}:${String(segIdx)}`

/** A cold, detached archive page has no active conversation tip.
 *  `left`: its rows that the chat left with /rewind. */
export function archiveModel(entries: ChatRow[], map: ToolResultMap, left?: ReadonlySet<string>) {
  return computeModel(entries, [{ from: 0, to: entries.length, left }], 0, { map, revision: 0 }, false)
}

function computeModel(
  currentEntries: ChatRow[],
  segs: CompactSegmentRange[],
  segIdx: number,
  tools: { map: ToolResultMap | undefined; revision: number },
  isLatestSegment = segs.length === 0 || segIdx === segs.length - 1,
  decorate?: (rows: ChatRow[]) => ChatRow[],
): RenderModel {
  const range = segs[segIdx]
  const scopedEntries = range ? currentEntries.slice(range.from, range.to) : currentEntries
  // Grouping must not join a row the person rewound away from with a kept one.
  const branch = isLatestSegment ? branchView(scopedEntries, range?.left) : null
  const chainUuids = branch?.active ?? null
  // An older part has no tip to follow: what was left there is all known.
  const gone = branch ? (chainUuids && branch.abandoned) : range?.left
  const timeline = decorate ? decorate(scopedEntries) : scopedEntries
  const shownEntries = gone?.size ? timeline.filter((e) => !e.uuid || !gone.has(e.uuid)) : timeline
  const merged = groupChatSegment(shownEntries)
  // toolResults stays over the FULL history — a tool_use in the active segment
  // can reference a tool_result outside it (looked up by tool_use_id). Shared
  // per tab (see getToolResults): every segment model referencing the SAME map
  // instead of building its own is what stopped the duplication.
  const toolResults = tools.map
  const visCtx = { toolResults, isLatestSegment, chainUuids }
  const replaced = replacedStops(merged)
  const { interruptFlags, skippedFlags } = buildInterruptSkipFlags(merged, replaced)

  // The in-flight turn bypasses chain membership during the stub hand-off.
  // All other filters still apply, including to bookkeeping after the reply.
  let tip = merged.length
  if (chainUuids) {
    tip = merged.length - 1
    for (let i = tip; i >= 0; i--) {
      if (merged[i]!.type === 'assistant') { tip = i; break }
    }
  }
  const tipCtx = { ...visCtx, chainUuids: null }
  const visibleMerged: ChatRow[] = []
  const timingRows: ChatRow[] = []
  const cuts: number[] = []
  for (let i = 0; i < merged.length; i++) {
    const e = merged[i]!
    const ctx = i >= tip ? tipCtx : visCtx
    const visible = entryIsVisible(e, ctx)
    if (visible || (isWorkStop(e) && (!e.uuid || !ctx.chainUuids || ctx.chainUuids.has(e.uuid)))) timingRows.push(e)
    if (replaced.has(e) || isInterruptUserEntry(e) || isSkippedUserEntry(e) || !visible) continue
    if (e.interruptedPreview && e.subtype === 'turn_interrupted' && e.type === 'system') cuts.push(visibleMerged.length)
    const interrupted = interruptFlags.has(e)
    const skipped = skippedFlags.has(e)
    visibleMerged.push(interrupted || skipped
      ? { ...e, interruptedByUser: interrupted || undefined, skippedByUser: skipped || undefined }
      : e)
  }

  for (const at of cuts.reverse()) showInterrupted(visibleMerged, at)

  // До первой реплики выбор модели уже виден в селекторе.
  if (isLatestSegment && segIdx === 0 && visibleMerged.every(row =>
    row.type === 'system' && row.subtype === 'engine_switch' && !row.parentUuid)) visibleMerged.length = 0
  const ver = `${tools.revision}|${interruptFlags.size}|${skippedFlags.size}`

  return { merged, toolResults, visibleMerged, ver, workPauses: workPauses(timingRows, shownEntries) }
}

interface StreamPosition {
  source: number
  merged: number
  visible?: number
}

// A long bookkeeping burst can put a live answer arbitrarily far from the
// end. Locate it once on structural changes. Sidechains are never displayed.
// If a grouping pass transformed a stream, recompute instead of replacing
// its derived content with the raw source.
function locateStreams(entries: ChatRow[], model: RenderModel, from = 0, to = entries.length): StreamPosition[] | undefined {
  const positions: StreamPosition[] = []
  let byRow: Map<ChatRow, StreamPosition> | undefined
  const end = Math.min(to, entries.length)
  for (let i = from; i < end; i++) {
    const row = entries[i]
    if (!row || row.__streaming === undefined || row.isSidechain) continue
    const position = { source: i, merged: -1 }
    positions.push(position)
    byRow ??= new Map()
    byRow.set(row, position)
  }
  if (!byRow) return positions
  for (let i = 0; i < model.merged.length; i++) {
    const position = byRow.get(model.merged[i]!)
    if (position) position.merged = i
  }
  if (positions.some(p => p.merged < 0)) return undefined
  for (let i = 0; i < model.visibleMerged.length; i++) {
    const row = model.visibleMerged[i]!
    if (row.__streaming === undefined) continue
    const position = byRow.get(row)
    if (!position) return undefined
    position.visible = i
  }
  return positions
}

function patchStubs(hit: CacheEntry, entries: ChatRow[]): boolean {
  if (!hit.streams) return false
  for (const { source, merged, visible } of hit.streams) {
    const current = entries[source]
    const previous = hit.model.merged[merged]!
    if (current === previous) continue
    // Settled stubs can change visibility as their content changes.
    if (!current?.__streaming || !previous.__streaming || current.message?.id !== previous.message?.id) return false
    hit.model.merged[merged] = current
    if (visible !== undefined) hit.model.visibleMerged[visible] = current
  }
  return true
}

/** The render models of the chats a view shows. */
export class RenderModels {
  readonly results: ToolResults
  private readonly cache = new Map<string, SegmentSlot>()

  constructor(prependedSince?: PrependedSince, private readonly decorate?: (tab: string, rows: ChatRow[]) => ChatRow[]) {
    this.results = new ToolResults(prependedSince)
  }

  /** The whole chat render model for a tab, memoized by (tabId, structureVersion,
   *  segment). A stream-only flush (same structureVersion, new entries ref) is an
   *  refresh of indexed live rows. A structural change recomputes. */
  get(
    tabId: string,
    currentEntries: ChatRow[],
    segs: CompactSegmentRange[],
    segIdx: number,
    structureVersion: number,
  ): RenderModel {
    const range = segs[segIdx]
    const segFrom = range?.from
    const segTo = range?.to
    const key = keyOf(tabId, segIdx)
    const tools = this.results.get(tabId, currentEntries, structureVersion)
    const slot = this.cache.get(key)
    const hit = slot?.get(tools)
    if (slot && hit && hit.structureVersion === structureVersion && hit.segFrom === segFrom && hit.segTo === segTo && hit.left === range?.left) {
      if (patchStubs(hit, currentEntries)) {
        this.cache.delete(key)
        this.cache.set(key, slot) // refresh LRU
        return hit.model
      }
    }
    const model = computeModel(currentEntries, segs, segIdx, tools, undefined, rows => this.decorate?.(tabId, rows) ?? rows)
    this.cache.delete(key) // re-insert at the newest (last) Map position for LRU
    const streams = locateStreams(currentEntries, model, segFrom, segTo)
    this.cache.set(key, new WeakMap([[tools, { structureVersion, segFrom, segTo, left: range?.left, model, streams }]]))
    while (this.cache.size > MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value
      if (oldest === undefined) break
      this.cache.delete(oldest)
    }
    return model
  }

  /** Evict every cached segment-model for a tab — call when its JSONL is cleared
   *  so a closed/compacted huge session's multi-MB model isn't retained. */
  drop(tabId: string): void {
    const prefix = `${tabId}:`
    for (const k of [...this.cache.keys()]) if (k.startsWith(prefix)) this.cache.delete(k)
    this.results.drop(tabId) // the heaviest part of the model — drop it too
  }
}
