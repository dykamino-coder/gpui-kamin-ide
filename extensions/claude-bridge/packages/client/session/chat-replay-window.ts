import { isChatStoredEntry } from './chat-stored-entries.js'
import { cachePosition } from './jsonl-cache-order.js'

// Cover the renderer window after dedup. Older pages come from the mirror.
export const REPLAY_TAIL_MAX = 4500

type Row = { type?: unknown; uuid?: string; _pos?: number; _ord?: number }
const position = (row: Row) => cachePosition(row) ?? Infinity
// Match the renderer's UUID identity. The raw mirror still indexes file offsets.
const keyOf = (row: Row) => row.uuid || row._pos

/** The recent chat rows of the host's cache, without its bookkeeping rows. A file replay can locate an untagged live row, putting it before
 * subsequent replies. Reconcile before counting the newest N records. */
export class ChatReplayWindow<R extends Row = Row> {
  private readonly index = new Map<string | number, R>()
  private readonly rows: R[] = []
  private unordered = false

  append(entries: readonly R[]): void {
    const rows = this.rows
    // Live rows may move below the current floor when the page locates them.
    const floor = rows.length >= REPLAY_TAIL_MAX && !this.unordered && rows[rows.length - 1]!._pos !== undefined
      ? position(rows[0]!) : -Infinity
    let last = rows.length ? position(rows[rows.length - 1]!) : -Infinity
    let replaced = false
    for (const row of entries) {
      if (!isChatStoredEntry(row)) continue
      const key = keyOf(row)
      const rank = position(row)
      const previous = key === undefined ? undefined : this.index.get(key)
      if (previous) {
        if (previous._pos !== undefined || row._pos === undefined) continue
        replaced = true
      } else if (rank < floor) continue
      if (key !== undefined) this.index.set(key, row)
      if (rank < last) this.unordered = true
      last = rank
      rows.push(row)
    }
    // Compact once per overlapping page, never search the array per UUID.
    if (replaced) {
      let kept = 0
      for (const row of rows) {
        const key = keyOf(row)
        if (key === undefined || this.index.get(key) === row) rows[kept++] = row
      }
      rows.length = kept
    }
    if (rows.length > REPLAY_TAIL_MAX) {
      this.order()
      for (const row of rows.splice(0, rows.length - REPLAY_TAIL_MAX)) {
        const key = keyOf(row)
        if (key !== undefined) this.index.delete(key)
      }
    }
  }

  private order(): void {
    if (!this.unordered) return
    this.rows.sort((a, b) => position(a) - position(b))
    this.unordered = false
  }

  tail(count: number): R[] {
    this.order()
    return count > 0 ? this.rows.slice(-count) : []
  }

  /** The host let these rows go; the window must not hold them in memory. */
  forget(dropped: ReadonlySet<R>): void {
    let kept = 0
    for (const row of this.rows) {
      if (!dropped.has(row)) { this.rows[kept++] = row; continue }
      const key = keyOf(row)
      if (key !== undefined && this.index.get(key) === row) this.index.delete(key)
    }
    this.rows.length = kept
  }

  reset(): void {
    this.rows.length = 0
    this.unordered = false
    this.index.clear()
  }
}
