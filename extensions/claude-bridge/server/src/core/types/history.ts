export interface HistoryCursor {
  head: string
  pos: number
  lastPos?: number
  lastUuid?: string
}

/** A cold panel needs the latest page even for a matching mirror. Keeping
 * the proof separate preserves this behaviour with older servers that only
 * know the incremental cursor. */
export type HistoryRequest = { mode?: 'paged' } & (
  | { cursor?: HistoryCursor; pageProof?: never }
  | { cursor?: never; pageProof: HistoryCursor }
)
