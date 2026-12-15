import type { JsonlEntryData } from '../types/jsonl'

/** Live rows received while reading an archive. Overwrite the oldest slot
 *  immediately and restore file order only once, on return to Current. */
export class PendingHistory {
  private readonly rows: JsonlEntryData[] = []
  private head = 0

  constructor(private readonly capacity: number) {}

  append(batch: JsonlEntryData[]): boolean {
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

  ordered(): JsonlEntryData[] {
    return this.head ? this.rows.slice(this.head).concat(this.rows.slice(0, this.head)) : this.rows
  }
}
