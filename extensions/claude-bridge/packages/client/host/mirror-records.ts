import { byteLength } from './transcript-storage.js'
/** The largest gap allowed between the cursor and the start of an appended batch.
 *  A live tail touches the cursor, give or take a few bytes of torn lines. A
 *  larger gap is a replay out of order, which the mirror must not take. */
export const MAX_APPEND_GAP_BYTES = 256 * 1024

/** `lastUuid` and `lastPos` must name the SAME record: the server proves the
 *  resume by reading the uuid at `lastPos`. Take the newest record of `records`
 *  that has both; a batch of uuid-less bookkeeping rows (`api-request`,
 *  `tools-used`, …) keeps the previous pair. Pairing a new row's `_pos` with an
 *  older uuid failed that proof on nearly every live reconnect. */
export function uuidProof(
  records: readonly { _pos?: number; uuid?: string }[],
  previous?: { lastUuid?: string | undefined; lastPos?: number | undefined } | null,
): { lastUuid?: string | undefined; lastPos?: number | undefined } {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i]!
    if (r.uuid && typeof r._pos === 'number') return { lastUuid: r.uuid, lastPos: r._pos }
  }
  return { lastUuid: previous?.lastUuid, lastPos: previous?.lastPos }
}

/** The run of `sorted` (by `_pos`) that continues `from` without a hole: each
 *  record starts at most MAX_APPEND_GAP_BYTES after the previous one ends. */
export function contiguous<T extends { _pos?: number; _posEnd?: number }>(sorted: readonly T[], from: number): T[] {
  const out: T[] = []
  let end = from
  for (const r of sorted) {
    if (r._pos! - end > MAX_APPEND_GAP_BYTES) break
    out.push(r)
    end = r._posEnd ?? r._pos! + byteLength(JSON.stringify(r)) + 1
  }
  return out
}

/** The rows of `sorted` after its last hole. */
export function newestRun<T extends { _pos?: number; _posEnd?: number }>(sorted: readonly T[]): readonly T[] {
  for (let i = sorted.length - 1; i > 0; i--) {
    const previous = sorted[i - 1]!
    const end = previous._posEnd ?? previous._pos! + byteLength(JSON.stringify(previous)) + 1
    if (sorted[i]!._pos! - end > MAX_APPEND_GAP_BYTES) return sorted.slice(i)
  }
  return sorted
}

export interface MirrorCursor {
  /** Fingerprint of the server file this mirror was built from. */
  head: string
  /** Bytes of the server file covered by this mirror. */
  pos: number
  /** uuid of the last record — a second, independent check that the server's
   *  view and ours agree at that offset. */
  lastUuid?: string | undefined
  lastPos?: number | undefined
}

// v3 preserves physical file order. Older timestamp-sorted mirrors cannot be
// searched by server byte position; replace them with a bounded tail snapshot.
export interface Sidecar extends MirrorCursor {
  v: 3
  /** Local mirror size (bytes) at sidecar write — `pos` is the SERVER offset,
   *  so it can't validate the local file. A mirror shorter than this means we
   *  died mid-write and lost a tail the cursor claims to hold (audit #70 C9).
   *  Absent on legacy sidecars → skip the check. */
  size?: number
}

/** Serialized bytes a mirror may have queued for disk before it stops at its
 *  cursor (the next resume fetches the rest from the server). */
export const MAX_PENDING_BYTES = 32 * 1024 * 1024

export type MirrorState = 'ok' | 'behind' | 'failed'
