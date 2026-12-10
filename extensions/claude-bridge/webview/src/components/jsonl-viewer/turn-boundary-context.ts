// What the turn-steps fold needs to know beyond the drawn rows (turn-steps.ts):
// which records the store holds or held (the record chain decides where a turn
// begins, not which prompt row happens to be loaded), and when a turn cut by a
// compaction began (the server's segment index carries it on the boundary).

import { segmentIndexByTab, type SegmentIndex } from '../../signals/all-segments'
import { jsonlSeenUuidsByTab } from '../../signals/jsonl'
import type { JsonlEntryData } from '../../types/jsonl'

export interface TurnBoundaryContext {
  known?: (uuid: string) => boolean
  turnStartAt: (boundary: JsonlEntryData) => number | undefined
  /** Inputs the fold result depends on (memo key). */
  seen?: Set<string>
  index?: SegmentIndex
}

export function turnBoundaryContext(tabId: string | null | undefined): TurnBoundaryContext {
  const seen = tabId ? jsonlSeenUuidsByTab.value.get(tabId) : undefined
  const index = tabId ? segmentIndexByTab.value.get(tabId) : undefined
  let starts: Map<string, number> | undefined
  return {
    known: seen ? (uuid) => seen.has(uuid) : undefined,
    turnStartAt: (boundary) => {
      if (!index || !boundary.timestamp) return undefined
      starts ??= new Map(index.boundaries.flatMap((b) => (b.turnStart ? [[b.ts, Date.parse(b.turnStart)] as const] : [])))
      const start = starts.get(boundary.timestamp)
      return start !== undefined && Number.isFinite(start) ? start : undefined
    },
    seen,
    index,
  }
}
