// Stable batch-only topological ordering for the shared chat store.
// File positions win when the canonical window has complete position metadata.
// Legacy/mirror rows can lack it: in a mixed window use timestamps on ONE scale
// for everyone, rather than moving every unpositioned old row behind the live
// tail. Parent edges still override back-dated synthetic attachments.
// Never called on per-token deltas; O(n log n) with an already-ordered fast path.

import { parentOrder } from './parent-order.js'

interface Orderable {
  uuid?: string | undefined
  parentUuid?: string | null | undefined
  __uuids?: string[] | undefined
  __streaming?: boolean | undefined
  _ord?: number | undefined
  _pos?: number | undefined
  timestamp?: string | undefined
}

const MAX = Number.MAX_SAFE_INTEGER
// Do not spread a cached timestamp from one canonical block onto its merged
// bubble, whose timestamp belongs to a different block. Identity cache also
// releases entries when the resident transcript window is evicted.
const timestamps = new WeakMap<Orderable, number>()

/** Immutable records share their timestamp between ordering and turn timing. */
export function recordTime(e: Orderable): number | undefined {
  if (!e.timestamp) return undefined
  let ts = timestamps.get(e)
  if (ts === undefined) {
    ts = Date.parse(e.timestamp)
    timestamps.set(e, ts)
  }
  return Number.isFinite(ts) ? ts : undefined
}

/** Timestamp is stable across reconnects; `_ord` is only a replay-local fallback. */
function sortKey(e: Orderable): number {
  const ts = recordTime(e)
  if (ts !== undefined) return ts
  if (typeof e._ord === 'number') return e._ord
  return MAX
}

// What a verified order proves about a window, kept with that exact array so a
// continuation is checked against it instead of re-reading the whole window:
// the key scale in use, the newest key, and the parents it references that are
// not in it (a later arrival of one moves it before its child).
interface OrderProof {
  canonical: boolean
  positioned: boolean
  monotone: boolean
  lastKey: number
  minOrd: number
  minPos: number
  dangling: ReadonlySet<string>
}
const proofs = new WeakMap<readonly object[], OrderProof>()
export const uuidsOf = (e: Orderable): string[] => e.__uuids ?? (e.uuid ? [e.uuid] : [])

// Every UUID in a merged message points to its first occurrence.
function indexUuids(rows: readonly Orderable[], from = 0): Map<string, number> {
  const index = new Map<string, number>()
  for (let i = from; i < rows.length; i++) {
    const row = rows[i]!
    if (row.__uuids) {
      for (const id of row.__uuids) if (!index.has(id)) index.set(id, i)
    } else if (row.uuid && !index.has(row.uuid)) index.set(row.uuid, i)
  }
  return index
}

/** `to` holds the same rows at the same positions with the same keys as `from`
 *  (a stub's text grew, a stub was re-snapshotted in place): its order is proven too. */
export function carryOrder(from: readonly object[], to: readonly object[]): void {
  const proof = proofs.get(from)
  if (proof) proofs.set(to, proof)
}

/** `next` is the ordered window `prefix` with rows appended after it (prefix
 *  rows unchanged, at the same positions). True when `next` is in order — then
 *  it carries the proof on — checked against the suffix only. False means the
 *  suffix does not simply continue the window: order it whole (orderEntries).
 *  `known(uuid)`: a row with that uuid was taken in earlier (it is in the
 *  prefix or was let go before it, so it can never arrive after a child). */
export function appendInOrder(prefix: readonly Orderable[], next: readonly Orderable[], known: (uuid: string) => boolean): boolean {
  const proof = proofs.get(prefix)
  const from = prefix.length
  if (!proof || next.length <= from) return false
  const { canonical, positioned, minPos } = proof
  for (let i = from; i < next.length; i++) {
    const e = next[i]!
    if (e.__streaming !== undefined) continue
    if (!canonical) return false // the first canonical rows choose the scale
    if (positioned && typeof e._pos !== 'number') return false // the scale changes
  }
  let minOrd = proof.minOrd
  const local = indexUuids(next, from)
  let lastKey = proof.lastKey
  let dangling: Set<string> | null = null
  for (let i = from; i < next.length; i++) {
    const e = next[i]!
    const k = positioned ? e._pos ?? MAX : sortKey(e)
    if (k < lastKey) return false
    lastKey = k
    if (typeof e._ord === 'number' && e._ord < minOrd) minOrd = e._ord
    for (const u of uuidsOf(e)) if (proof.dangling.has(u)) return false // a child is already held
    const p = e.parentUuid
    if (!p) continue
    const pi = local.get(p)
    if (pi !== undefined) {
      if (pi > i) return false
    } else if (!known(p)) (dangling ??= new Set(proof.dangling)).add(p)
  }
  proofs.set(next, { monotone: proof.monotone, canonical, positioned, lastKey, minOrd, minPos, dangling: dangling ?? proof.dangling })
  return true
}

function prove<T extends Orderable>(out: T[], positioned: boolean, canonical: boolean, lastKey: number, idxByUuid: Map<string, number>): T[] {
  const dangling = new Set<string>()
  let minOrd = MAX, minPos = MAX, previous = -Infinity
  let monotone = positioned
  for (const e of out) {
    if (e.parentUuid && !idxByUuid.has(e.parentUuid)) dangling.add(e.parentUuid)
    if (typeof e._ord === 'number' && e._ord < minOrd) minOrd = e._ord
    if (positioned) {
      const key = e._pos ?? MAX
      monotone &&= key >= previous
      previous = key
      minPos = Math.min(minPos, key)
    }
  }
  proofs.set(out, { monotone, canonical, positioned, lastKey, minOrd, minPos, dangling })
  return out
}

/** Ordinals are local to a replay. Place older rows below the entire window,
 * even if parent ordering put its lowest ordinal somewhere in the middle. */
export function minimumOrdinal(rows: readonly Orderable[]): number {
  const proof = proofs.get(rows)
  if (proof) return proof.minOrd
  let min = MAX
  for (const e of rows) if (typeof e._ord === 'number' && e._ord < min) min = e._ord
  return min
}

/** The caller appended a deduplicated older page to a private copy of held.
 * Rotate it to the front only if its positions strictly precede the window
 * and every parent is earlier on the page or still missing. On failure the
 * copy is unchanged and the caller can run the full topological sort. */
export function prependInOrder<T extends Orderable>(
  held: readonly T[],
  next: T[],
  known: (uuid: string) => boolean,
): boolean {
  return insertInOrder(held, next, known, true) === 0
}

/** A replay fills a gap before a tail already on screen. Only move the
 * incoming run when file positions alone establish the combined order and
 * every parent edge still agrees. Otherwise leave the copy for orderEntries. */
export function insertInOrder<T extends Orderable>(
  held: readonly T[], next: T[], known: (uuid: string) => boolean, frontOnly = false,
): number | undefined {
  const proof = proofs.get(held)
  const first = next[held.length]?._pos
  if (!proof?.positioned || first === undefined || !(first < proof.lastKey)) return
  const before = first < proof.minPos
  if (!before && (frontOnly || !proof.monotone)) return
  let at = 0, end = before ? 0 : held.length
  while (at < end) {
    const mid = (at + end) >>> 1
    if ((held[mid]!._pos ?? MAX) < first) at = mid + 1
    else end = mid
  }
  const run = next.slice(held.length)
  if (orderEntries(run) !== run) return
  const part = proofs.get(run)
  const limit = before ? proof.minPos : held[at]?._pos ?? MAX
  if (!part?.monotone || !(part.lastKey < limit)) return
  const previous = at ? uuidsOf(held[at - 1]!) : []
  const dangling = new Set(proof.dangling)
  for (const parent of part.dangling) {
    if (!known(parent)) dangling.add(parent)
    else if (!previous.includes(parent)) return
  }
  for (const row of run) {
    if (row.__streaming !== undefined) return
    for (const id of uuidsOf(row)) {
      if (!dangling.delete(id)) continue
      // A newly found parent is safe only before every waiting child.
      for (let i = 0; i < at; i++) if (held[i]!.parentUuid === id) return
    }
  }
  next.copyWithin(at + run.length, at, held.length)
  for (let i = 0; i < run.length; i++) next[at + i] = run[i]!
  proofs.set(next, { ...proof, dangling, minPos: Math.min(proof.minPos, first), minOrd: Math.min(proof.minOrd, part.minOrd) })
  return at
}

export function orderEntries<T extends Orderable>(entries: T[]): T[] {
  const n = entries.length
  if (!n) return entries

  // Precompute the sort key ONCE per entry. `sortKey` does a `Date.parse` (not
  // free), and it is consulted in the fast-path scan AND O(n log n) times across
  // the heap comparisons — computing it n times up front instead turns that into
  // one parse per row, the dominant cost on a full 4000-row window.
  const keys = new Float64Array(n)
  let canonical = false
  let positioned = true
  for (const e of entries) {
    if (e.__streaming !== undefined) continue
    canonical = true
    if (typeof e._pos !== 'number') { positioned = false; break }
  }
  positioned &&= canonical
  const idxByUuid = indexUuids(entries)
  let lastKey = -Infinity
  for (let i = 0; i < n; i++) {
    const entry = entries[i]!
    const key = positioned ? entry._pos ?? MAX : sortKey(entry)
    keys[i] = key
    if (key > lastKey) lastKey = key
  }

  // Already ordered keys with parents before children need no heap pass.
  let inOrder = true
  let prevKey = -1
  for (let i = 0; i < n; i++) {
    const k = keys[i]!
    if (k < prevKey) { inOrder = false; break }
    prevKey = k
    const p = entries[i]!.parentUuid
    if (p) { const pi = idxByUuid.get(p); if (pi !== undefined && pi > i) { inOrder = false; break } }
  }
  if (inOrder) return prove(entries, positioned, canonical, keys[n - 1]!, idxByUuid)

  const { out, cycle } = parentOrder(entries, keys, idxByUuid)
  if (cycle) return out // a cycle has no order to continue
  // A child can sort before its later-keyed parent: the newest key is the max.
  return prove(out, positioned, canonical, lastKey, idxByUuid)
}
