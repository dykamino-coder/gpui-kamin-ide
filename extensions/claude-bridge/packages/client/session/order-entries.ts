// Stable batch-only topological ordering for the shared chat store.
// File positions win when the canonical window has complete position metadata.
// Legacy/mirror rows can lack it: in a mixed window use timestamps on ONE scale
// for everyone, rather than moving every unpositioned old row behind the live
// tail. Parent edges still override back-dated synthetic attachments.
// Never called on per-token deltas; O(n log n) with an already-ordered fast path.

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
  proofs.set(next, { canonical, positioned, lastKey, minOrd, minPos, dangling: dangling ?? proof.dangling })
  return true
}

function prove<T extends Orderable>(out: T[], positioned: boolean, canonical: boolean, lastKey: number, idxByUuid: Map<string, number>): T[] {
  const dangling = new Set<string>()
  let minOrd = MAX, minPos = MAX
  for (const e of out) {
    if (e.parentUuid && !idxByUuid.has(e.parentUuid)) dangling.add(e.parentUuid)
    if (typeof e._ord === 'number' && e._ord < minOrd) minOrd = e._ord
    if (positioned) minPos = Math.min(minPos, e._pos ?? MAX)
  }
  proofs.set(out, { canonical, positioned, lastKey, minOrd, minPos, dangling })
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
  const proof = proofs.get(held)
  if (!proof?.positioned || next.length <= held.length) return false
  const page = next.slice(held.length)
  if (orderEntries(page) !== page) return false
  const older = proofs.get(page)
  if (!older?.positioned || !(older.lastKey < proof.minPos)) return false
  for (const parent of older.dangling) if (known(parent)) return false

  const dangling = new Set(proof.dangling)
  for (const row of page) {
    if (row.__streaming !== undefined) return false
    for (const id of uuidsOf(row)) dangling.delete(id)
  }
  for (const parent of older.dangling) dangling.add(parent)
  next.copyWithin(page.length, 0, held.length)
  for (let i = 0; i < page.length; i++) next[i] = page[i]!
  proofs.set(next, { ...proof, minPos: older.minPos, minOrd: Math.min(older.minOrd, proof.minOrd), dangling })
  return true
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

  // Ready-set = a min-heap of indegree-0 indices ordered by (key, arrival).
  const heap: number[] = []
  const less = (a: number, b: number): boolean => {
    const ka = keys[a]!, kb = keys[b]!
    return ka !== kb ? ka < kb : a < b // arrival-index tie-break = stable
  }
  const up = (from: number): void => {
    let i = from
    while (i > 0) {
      const par = (i - 1) >> 1
      if (less(heap[i]!, heap[par]!)) { const t = heap[i]!; heap[i] = heap[par]!; heap[par] = t; i = par } else break
    }
  }
  const push = (x: number): void => { heap.push(x); up(heap.length - 1) }
  const pop = (): number => {
    const top = heap[0]!
    const last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1, r = 2 * i + 2
        let m = i
        if (l < heap.length && less(heap[l]!, heap[m]!)) m = l
        if (r < heap.length && less(heap[r]!, heap[m]!)) m = r
        if (m === i) break
        const t = heap[i]!; heap[i] = heap[m]!; heap[m] = t; i = m
      }
    }
    return top
  }

  // A transcript row has at most one parent. Link siblings by index instead
  // of allocating an array for every row, including all the leaves.
  const firstChild = new Int32Array(n).fill(-1)
  const sibling = new Int32Array(n).fill(-1)
  for (let i = 0; i < n; i++) {
    const p = entries[i]!.parentUuid
    const parent = p ? idxByUuid.get(p) : undefined
    if (parent === undefined || parent === i) push(i)
    else {
      sibling[i] = firstChild[parent]!
      firstChild[parent] = i
    }
  }

  const out: T[] = []
  while (heap.length) {
    const i = pop()
    out.push(entries[i]!)
    for (let c = firstChild[i]!; c !== -1; c = sibling[c]!) push(c)
  }

  // Safety net: a cycle or a parent-that-points-forward-and-loops would leave
  // entries unemitted (measured chain gaps = 0, so this ~never fires). Append
  // them in (key, arrival) order rather than dropping anything.
  if (out.length < n) {
    const seen = new Set(out)
    const rest: number[] = []
    for (let i = 0; i < n; i++) if (!seen.has(entries[i]!)) rest.push(i)
    rest.sort((a, b) => (less(a, b) ? -1 : 1)) // same (key, arrival) order as the heap
    for (const i of rest) out.push(entries[i]!)
    return out // no proof: a cycle has no order to continue
  }
  // A child can sort before its later-keyed parent: the newest key is the max.
  return prove(out, positioned, canonical, lastKey, idxByUuid)
}
