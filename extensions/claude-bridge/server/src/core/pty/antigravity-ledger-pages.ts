import type { StepRecord } from './antigravity-step-ledger'

const PAGE = 256
type Page = { min: number; max: number; offset: number; end: number }
type Load = (offset: number, end: number) => Map<number, StepRecord>

/** Parallel tools may finish out of order. Keep a range per physical page
 * and start another sorted run only when consecutive ranges overlap.
 * Look up newer runs first so a repeated index still resolves to its last row. */
export class LedgerPages {
  private readonly pages: Page[] = []
  private readonly runs = [0]
  private readonly cache = new Map<number, Map<number, StepRecord>>()
  private count = 0

  get resident(): number {
    let count = 0
    for (const records of this.cache.values()) count += records.size
    return count
  }

  add(index: number, offset: number, end: number): void {
    if (this.count++ % PAGE === 0) this.pages.push({ min: index, max: index, offset, end })
    const at = this.pages.length - 1
    const page = this.pages[at]!
    page.min = Math.min(page.min, index)
    page.max = Math.max(page.max, index)
    page.end = end
    this.cache.delete(at)
    if (at > this.runs[this.runs.length - 1]! && page.min <= this.pages[at - 1]!.max) this.runs.push(at)
  }

  get(index: number, load: Load): StepRecord | undefined {
    for (let run = this.runs.length - 1; run >= 0; run--) {
      let low = this.runs[run]!
      const end = this.runs[run + 1] ?? this.pages.length
      let high = end
      while (low < high) {
        const mid = low + Math.floor((high - low) / 2)
        if (this.pages[mid]!.max < index) low = mid + 1
        else high = mid
      }
      if (low === end || this.pages[low]!.min > index) continue
      let records = this.cache.get(low)
      if (!records) {
        const page = this.pages[low]!
        records = load(page.offset, page.end)
        if (this.cache.size === 2) this.cache.delete(this.cache.keys().next().value!)
        this.cache.set(low, records)
      }
      const hit = records.get(index)
      if (hit) return hit
    }
    return undefined
  }
}
