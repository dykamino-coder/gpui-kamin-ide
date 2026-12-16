// Paged history of a session: how a client asks the server for pages of the
// transcript and reads what comes back. The pager holds no records: pages go
// straight to the caller's store, so the client keeps one copy of the history.

/** What a local copy can prove it holds; the server sends only what follows. */
export interface HistoryCursor {
  head: string
  pos: number
  lastPos?: number | undefined
  lastUuid?: string | undefined
}

/** The compact-segment index the server builds from the whole transcript. */
export interface SegmentIndex {
  boundaries: { ts: string; turnStart?: string }[]
  counts: number[]
}

/** One block of a transcript message. Known kinds are typed; others keep their fields. */
export interface ContentBlock {
  type: 'text' | 'thinking' | 'tool_use' | 'tool_result' | 'image' | (string & {})
  text?: string
  thinking?: string
  [field: string]: unknown
}

/** One record of a conversation's transcript, as history pages and live entries carry it. */
export interface TranscriptRecord {
  type: 'user' | 'assistant' | 'system' | (string & {})
  uuid?: string
  timestamp?: string
  isSidechain?: boolean
  message?: { id?: string; role?: string; content?: string | ContentBlock[] }
  [field: string]: unknown
}

/** A page of records older than `beforePos` (scrolling up), or the newest page
 *  of an archived segment [fromTs, toTs) when `beforePos` is absent. */
export interface HistoryPage {
  fromTs: string
  toTs: string
  records: TranscriptRecord[]
  beforePos?: number | undefined
  nextPos?: number | undefined
}

/** The `history` field of a session start: paged, from `cursor` when the client
 *  holds a copy. `proveFirst` sends the cursor as a proof the server checks
 *  before it trusts the copy (a cold start whose tail holds agent calls). */
export function historyStart(cursor?: HistoryCursor | null, proveFirst = false) {
  return { mode: 'paged' as const, ...(!cursor ? {} : proveFirst ? { pageProof: cursor } : { cursor }) }
}

/** Ask for the records just older than `beforePos`, within [fromTs, toTs). */
export function olderPageRequest(beforePos: number, range?: { fromTs?: string; toTs?: string }) {
  return {
    type: 'jsonl:segment-request' as const,
    fromTs: range?.fromTs ?? '',
    toTs: range?.toTs ?? '',
    beforePos,
    paged: true as const,
  }
}

/** Ask for the newest page of the archived segment [fromTs, toTs); empty bounds are open. */
export function segmentRequest(fromTs: string, toTs: string) {
  return { type: 'jsonl:segment-request' as const, fromTs, toTs, paged: true as const }
}

/** A `jsonl:segment-response` as the page it answers. Stateless: the response
 *  carries its own range, so no request is remembered. */
export function historyPage<F extends { fromTs?: unknown; toTs?: unknown; records?: unknown; beforePos?: unknown; nextPos?: unknown }>(
  frame: F,
): { kind: 'older'; page: F & HistoryPage } | { kind: 'segment'; page: HistoryPage } {
  // An older page goes on whole: the window it extends checks its own fields.
  if (frame.beforePos !== undefined) return { kind: 'older', page: frame as F & HistoryPage }
  return {
    kind: 'segment',
    page: {
      fromTs: frame.fromTs as string,
      toTs: frame.toTs as string,
      records: Array.isArray(frame.records) ? (frame.records as TranscriptRecord[]) : [],
      nextPos: frame.nextPos as number | undefined,
    },
  }
}

/** What a `jsonl:status` frame says about the history replay. */
export interface HistoryStatus {
  status: string
  /** true: the replay finished; false: a replay starts; undefined: neither. */
  replayComplete?: boolean
  /** The transcript was replaced: drop every record held for it. */
  compacted: boolean
  segmentIndex?: SegmentIndex
  /** The transcript's identity, for a local copy to prove itself later. */
  fileHead?: string
}

export function historyStatus(frame: {
  status?: unknown
  replayComplete?: unknown
  compacted?: unknown
  segmentIndex?: unknown
  replayProgress?: unknown
  fileHead?: unknown
}): HistoryStatus {
  const status = typeof frame.status === 'string' ? frame.status : ''
  const compacted = frame.compacted === true
  const segmentIndex = frame.segmentIndex as SegmentIndex | undefined
  // Older servers announce a replay start with a bare `watching`. Index and
  // progress updates use the same status and must not restart that replay.
  const startsLegacyReplay = status === 'watching' && (compacted || (!segmentIndex && !frame.replayProgress))
  const replayComplete =
    typeof frame.replayComplete === 'boolean' ? frame.replayComplete : startsLegacyReplay ? false : undefined
  return {
    status,
    compacted,
    ...(replayComplete === undefined ? {} : { replayComplete }),
    ...(segmentIndex ? { segmentIndex } : {}),
    ...(typeof frame.fileHead === 'string' && frame.fileHead ? { fileHead: frame.fileHead } : {}),
  }
}
