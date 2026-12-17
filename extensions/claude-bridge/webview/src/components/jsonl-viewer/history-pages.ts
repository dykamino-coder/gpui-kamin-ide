// Only cursors survive eviction. Reloading a newer page uses the same exclusive
// before-position as its first read; payloads never accumulate with scroll depth.
export const HISTORY_PAGE_SIZE = 200
interface Page<T> { before: number; next: number; records?: T[] }
export class HistoryPages<T> {
  private pages: Page<T>[]
  private latest: T[]
  private low = 0
  private high = 0
  constructor(records: T[], before: number) {
    this.latest = records.slice()
    this.pages = [{ before: Number.MAX_SAFE_INTEGER, next: before, records: this.latest }]
  }
  latestRecords(): T[] { return this.latest }
  get hasNewer(): boolean { return this.low > 0 }
  get atStart(): boolean { return this.pages[this.high]!.next <= 0 }
  target(direction: 'older' | 'newer'): { index: number; before: number; records?: T[] } | undefined {
    const index = direction === 'older' ? this.high + 1 : this.low - 1
    if (index < 0 || (direction === 'older' && this.atStart)) return
    const page = this.pages[index]
    return { index, before: page?.before ?? this.pages[this.high]!.next, records: index === 0 ? this.latest : page?.records }
  }
  accept(index: number, before: number, next: number, records: T[]): T[] {
    this.pages[index] = { before, next, records }
    if (index > this.high) { this.low = Math.max(0, index - 1); this.high = index }
    else if (index < this.low) { this.low = index; this.high = Math.min(this.pages.length - 1, index + 1) }
    for (let i = 0; i < this.pages.length; i++) {
      if (i < this.low || i > this.high) delete this.pages[i]!.records
    }
    const out: T[] = []
    for (let i = this.high; i >= this.low; i--) out.push(...(this.pages[i]!.records ?? []))
    return out
  }
}
