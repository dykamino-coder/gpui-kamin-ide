// Live transcript rows that arrive while a view reads an archived segment.
// The buffer is a ring: when it is full, the oldest row is overwritten at
// once. File order is restored only once, when the view returns to the
// current segment.
export class PendingHistory<T> {
  private readonly rows: T[] = []
  private head = 0

  constructor(private readonly capacity: number) {}

  /** True when rows were dropped to make room (the view must re-read the current window). */
  append(batch: readonly T[]): boolean {
    const overflow = this.rows.length + batch.length > this.capacity
    for (let i = Math.max(0, batch.length - this.capacity); i < batch.length; i++) {
      if (this.rows.length < this.capacity) this.rows.push(batch[i]!)
      else {
        this.rows[this.head] = batch[i]!
        this.head = (this.head + 1) % this.capacity
      }
    }
    return overflow
  }

  /** The kept rows, oldest first. */
  ordered(): T[] {
    return this.head ? this.rows.slice(this.head).concat(this.rows.slice(0, this.head)) : this.rows
  }
}