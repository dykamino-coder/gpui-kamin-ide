import { signal } from '@preact/signals'
import { removeTabValue } from './tab-value'
import type { ChildAgentRecord } from './agent-tree-types'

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
  agentRows?: unknown[]
  /** Every child agent of the session (server child index); see hooks/child-agents.ts. */
  childAgents?: ChildAgentRecord[]
}

export const segmentIndexByTab = signal<Map<string, SegmentIndex>>(new Map())

/** Agent metadata is sent only when it changed: an index without it keeps the last. */
export function setSegmentIndex(tabId: string, index: SegmentIndex): void {
  const next = new Map(segmentIndexByTab.value)
  const prev = next.get(tabId)
  next.set(tabId, {
    ...index,
    ...(!index.agentRows && prev?.agentRows && { agentRows: prev.agentRows }),
    ...(!index.childAgents && prev?.childAgents && { childAgents: prev.childAgents }),
  })
  segmentIndexByTab.value = next
}

export function dropSegmentIndex(tabId: string): void {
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
}

// Keep indices and counts only. Holding the original boundary entries here
// retained closed chats' first messages and their attachments until eviction.
interface SegCacheEntry {
  version: number
  length: number
  segs: CompactSegment[]
}
export const segCache = new Map<string, SegCacheEntry>()

// A timestamp follows the same segment as older history is prepended.
// An absent choice follows the latest segment.
export const activeSegmentTsByTab = signal<Map<string, string>>(new Map())

export function forgetCompactSegments(tabId: string): void {
  segCache.delete(tabId)
  removeTabValue(activeSegmentTsByTab, tabId)
}
