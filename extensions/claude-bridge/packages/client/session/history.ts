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
  /** Byte ranges of the file the chat left with /rewind, compactions included. */
  left?: [number, number][]
}

import type { JsonlEntry } from './transcript-model.js'

/** One block of a transcript message: the transcript model's block (transcript-model.ts). */
export type { ContentBlock } from './transcript-model.js'

/** One record of a conversation's transcript, as history pages and live entries
 *  carry it: the transcript model's record (transcript-model.ts). */
export type TranscriptRecord = JsonlEntry

/** A page of records older than `beforePos` (scrolling up), or the newest page
 *  of an archived segment [fromTs, toTs) when `beforePos` is absent. */
export interface HistoryPage {
  fromTs: string
  toTs: string
  records: TranscriptRecord[]
  beforePos?: number | undefined
  nextPos?: number | undefined
  /** The host has no readable transcript yet. Keep the current cursor. */
  unavailable?: boolean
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

/** A response that is not a page: which request it names (as far as it can be
 *  read) and what is wrong with it. Never an empty page: an empty history is
 *  `records: []`. */
export interface InvalidPage {
  fromTs: string
  toTs: string
  beforePos?: number | undefined
  reason: string
}

export type PageReading<F> =
  | { kind: 'older'; page: F & HistoryPage & { beforePos: number } }
  | { kind: 'segment'; page: HistoryPage }
  | { kind: 'invalid'; older: boolean; page: InvalidPage }

const position = (value: unknown): boolean => value === undefined || (Number.isSafeInteger(value) && (value as number) >= 0)
const record = (value: unknown): boolean => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A `jsonl:segment-response` as the page it answers. Stateless: the response
 *  carries its own range, so no request is remembered. Both kinds are checked
 *  before anyone reads them: the range is strings, positions are whole
 *  numbers, records an array of objects (their blocks, of any kind, are kept
 *  as they are). Anything else is `invalid`, never a page. */
export function historyPage<F extends { fromTs?: unknown; toTs?: unknown; records?: unknown; beforePos?: unknown; nextPos?: unknown; bytesRead?: unknown; endPos?: unknown; unavailable?: unknown }>(
  frame: F,
): PageReading<F> {
  const older = frame.beforePos !== undefined
  const fromTs = typeof frame.fromTs === 'string' ? frame.fromTs : ''
  const toTs = typeof frame.toTs === 'string' ? frame.toTs : ''
  const beforePos = older && position(frame.beforePos) ? (frame.beforePos as number) : undefined
  const reason =
    frame.fromTs !== fromTs || frame.toTs !== toTs
      ? 'the page range is not a pair of strings'
      : !position(frame.beforePos) || !position(frame.nextPos)
        ? 'a page position is not a whole number'
        : frame.unavailable !== undefined && typeof frame.unavailable !== 'boolean'
          ? 'unavailable must be boolean'
          : !Array.isArray(frame.records)
            ? 'the records are not a list'
            : !frame.records.every(record)
              ? 'a record is not an object'
              : null
  if (reason) return { kind: 'invalid', older, page: { fromTs, toTs, ...(older ? { beforePos } : {}), reason: `Invalid history page: ${reason}` } }
  // An older page goes on whole: the window it extends reads its other fields.
  if (older) {
    const page = frame as F & HistoryPage & { beforePos: number }
    // In 6.3.267 a mirror can ask for the preceding live page before the
    // watcher knows its file. A real read always reports endPos, even at EOF.
    if (page.beforePos > 0 && !fromTs && !toTs && !page.records.length &&
        page.nextPos === 0 && page.bytesRead === 0 && page.endPos === undefined)
      return { kind: 'older', page: { ...page, unavailable: true } }
    return { kind: 'older', page }
  }
  return {
    kind: 'segment',
    page: { fromTs, toTs, records: frame.records as TranscriptRecord[], nextPos: frame.nextPos as number | undefined },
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
