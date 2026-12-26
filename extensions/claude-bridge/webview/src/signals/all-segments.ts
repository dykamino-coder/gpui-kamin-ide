import { signal } from '@preact/signals'
import { removeTabValue } from './tab-value'
import type { ChildAgentRecord } from '@kamin/bridge-client/chat-view'
import type { TaskHistory } from '@kamin/bridge-contracts/task-history-index'
import type { BranchSegments } from '@kamin/bridge-client/transcript'

// The FULL compact-segment index for a tab, read from the disk mirror (the
// complete transcript) — every segment INCLUDING ones the renderer trimmed out
// of its resident window, keyed by TIMESTAMP with per-segment record counts.
// `compactSegments` can only ever see the boundaries inside the window; this is
// what lets the strip show them all with counts and load an out-of-window one.
// `counts` has one more entry than `boundaries`: counts[0] = the original
// pre-compaction conversation, counts[j] = the segment starting at boundaries[j-1].
//
// `turnStart`: the prompt time of the turn a boundary cut (the server's index),
// so the steps of that turn in the next segment are timed from its prompt.
export interface SegmentIndex {
  boundaries: { ts: string; turnStart?: string }[]
  counts: number[]
  /** Byte ranges of the file the chat left with /rewind, compactions included. */
  left?: [number, number][]
  agentRows?: unknown[]
  /** The Todos and Plan lists of the whole transcript; a page holds only its newest rows. */
  lists?: TaskHistory
  /** The lists did not change up to this place of the file: sent in place of `lists`. */
  listsReadTo?: number
  /** Every child agent of the session (server child index); see client view/agents/child-agents.ts. */
  childAgents?: ChildAgentRecord[]
}

export const segmentIndexByTab = signal<Map<string, SegmentIndex>>(new Map())

// It moves with every record, so it is no part of the signal the panels read.
const listsReadTo = new Map<string, number>()
/** The server's lists hold every task written before this place of the file. */
export const tasksListedTo = (tabId: string): number =>
  listsReadTo.get(tabId) ?? segmentIndexByTab.peek().get(tabId)?.lists?.end ?? -1

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b)

/** Lists and agent metadata are sent only when they changed: an index without them keeps the last.
 *  The server resends the whole index on every announcement; a field equal to the
 *  one held keeps its reference, and an index equal in every field publishes
 *  nothing, so the panels that read it do not re-render on an unchanged index. */
export function setSegmentIndex(tabId: string, { listsReadTo: readTo, ...index }: SegmentIndex): void {
  if (readTo !== undefined) listsReadTo.set(tabId, readTo)
  else if (index.lists) listsReadTo.delete(tabId)
  const prev = segmentIndexByTab.value.get(tabId)
  const incoming: SegmentIndex = {
    ...index,
    ...(!index.agentRows && prev?.agentRows && { agentRows: prev.agentRows }),
    ...(!index.lists && prev?.lists && { lists: prev.lists }),
    ...(!index.childAgents && prev?.childAgents && { childAgents: prev.childAgents }),
  }
  const keys = Object.keys(incoming) as (keyof SegmentIndex)[]
  const merged = Object.fromEntries(keys.map((key) => [key, prev && same(incoming[key], prev[key]) ? prev[key] : incoming[key]])) as unknown as SegmentIndex
  if (prev && keys.length === Object.keys(prev).length && keys.every((key) => merged[key] === prev[key])) return
  segmentIndexByTab.value = new Map(segmentIndexByTab.value).set(tabId, merged)
}

export function dropSegmentIndex(tabId: string): void {
  listsReadTo.delete(tabId)
  removeTabValue(segmentIndexByTab, tabId)
}

export interface CompactSegment {
  from: number
  to: number
  ts?: string
  /** Count of entries that actually render in the chat panel — excludes
   *  meta/caveat/snapshot/attachment/tool-result rows that the viewer
   *  hides. The raw `to - from` overcounts by ~10× because most JSONL
   *  rows are protocol noise. Used by the segment-tab pill so the
   *  badge matches what the user sees.*/
  visibleCount: number
  /** Rows inside this segment that the chat left with /rewind. */
  left?: ReadonlySet<string>
}

// Keep indices and counts only. Holding the original boundary entries here
// retained closed chats' first messages and their attachments until eviction.
interface SegCacheEntry {
  version: number
  length: number
  segs: CompactSegment[]
  /** What the rows say; appended rows extend it. */
  branch: BranchSegments
  /** The answer the last row is a part of. */
  answer: string | undefined
  /** The server's ranges these segments were cut with. */
  left: [number, number][] | undefined
}
export const segCache = new Map<string, SegCacheEntry>()

// A timestamp follows the same segment as older history is prepended.
// An absent choice follows the latest segment.
export const activeSegmentTsByTab = signal<Map<string, string>>(new Map())

export function forgetCompactSegments(tabId: string): void {
  segCache.delete(tabId)
  removeTabValue(activeSegmentTsByTab, tabId)
}
