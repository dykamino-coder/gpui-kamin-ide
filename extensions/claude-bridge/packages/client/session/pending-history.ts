// A bounded suffix of live transcript rows or diagnostic events in arrival order.
export class PendingHistory<T> {
  private readonly rows: T[] = []
  private head = 0

  constructor(private readonly capacity: number) {}

  /** True when rows were dropped to make room (the view must re-read the current window). */
  append(batch: readonly T[]): boolean {
    const overflow = this.rows.length + batch.length > this.capacity
    for (let i = Math.max(0, batch.length - this.capacity); i < batch.length; i++) {
      this.push(batch[i]!)
    }
    return overflow
  }

  push(row: T): void {
    if (this.rows.length < this.capacity) this.rows.push(row)
    else {
      this.rows[this.head] = row
      this.head = (this.head + 1) % this.capacity
    }
  }

  /** Snapshot in arrival order, independent of subsequent writes. */
  ordered(): T[] {
    return this.head ? this.rows.slice(this.head).concat(this.rows.slice(0, this.head)) : this.rows.slice()
  }
}
