//! Журнал ограничен ёмкостью хоста. Отдельная нумерация совпадений позволяет
//! вытеснять голову без переноса хвоста и искать видимые строки по высоте.
import { CircularBuffer } from '@kamin/bridge-contracts/circular-buffer'
import { LOG_CAPACITY, type LogEntry } from '@kamin/bridge-contracts/bridge-log'

export type LevelFilter = 'all' | LogEntry['level']
export const estimate = 28

export interface LogItem {
  id: number
  entry: LogEntry
  height: number
  offset: number
  index: number
  expanded: boolean
}

export class LogBuffer {
  // До кадра снимок, по которому пользователь прокручивает список, неизменен.
  readonly pending = new CircularBuffer<LogEntry>(LOG_CAPACITY)
  flush() {
    while (this.pending.length) this.append(this.pending.shift()!)
  }

  private legacy = 0
  private records = new Map<number, LogItem>()
  private matches = new Map<number, LogItem>()
  private first = 0
  private level: LevelFilter = 'all'
  private query = ''
  counts = { info: 0, warn: 0, error: 0 }

  get size() { return this.records.size }
  get length() { return this.matches.size }
  at(i: number) { return this.matches.get(this.first + i)! }
  indexOf(id: number) {
    const item = this.records.get(id)
    return item && this.matches.get(item.index) === item ? item.index - this.first : -1
  }

  top = (i: number): number => {
    if (!i) return 0
    const prev = this.at(i - 1)
    return prev.offset + prev.height - this.at(0).offset
  }

  private include(item: LogItem) {
    const { entry } = item
    if (this.level !== 'all' && entry.level !== this.level) return
    if (this.query && !entry.message.toLowerCase().includes(this.query)
      && !entry.source.toLowerCase().includes(this.query)) return
    const prev = this.at(this.length - 1)
    item.offset = prev ? prev.offset + prev.height : 0
    item.index = this.first + this.length
    this.matches.set(item.index, item)
  }

  filter(level: LevelFilter, search: string) {
    this.level = level
    this.query = search.trim().toLowerCase()
    this.matches.clear()
    this.first = 0
    for (const item of this.records.values()) this.include(item)
  }

  private append(entry: LogEntry) {
    const id = entry.seq ?? --this.legacy
    if (this.records.has(id)) return
    if (this.size === LOG_CAPACITY) {
      const oldest = this.records.values().next().value!
      this.records.delete(oldest.id)
      this.counts[oldest.entry.level]--
      if (oldest === this.at(0)) this.matches.delete(this.first++)
    }
    const item = { id, entry, height: estimate, offset: 0, index: -1, expanded: false }
    this.records.set(id, item)
    this.counts[entry.level]++
    this.include(item)
  }

  private replace(entries: LogEntry[]) {
    const previous = this.records
    this.records = new Map()
    this.matches.clear()
    this.first = 0
    this.counts = { info: 0, warn: 0, error: 0 }
    for (const entry of entries.slice(-LOG_CAPACITY)) {
      const item = entry.seq === undefined ? undefined : previous.get(entry.seq)
      if (!item) this.append(entry)
      else {
        this.records.set(item.id, item)
        this.counts[entry.level]++
        this.include(item)
      }
    }
  }

  snapshot(entries: LogEntry[]) {
    this.flush()
    const last = entries.at(-1)?.seq ?? 0
    const live = Array.from(this.records.values(), item => item.entry)
    this.replace([...entries, ...live.filter(e => (e.seq ?? Infinity) > last)])
  }

  clear(through: number) {
    this.flush()
    this.replace(Array.from(this.records.values(), item => item.entry).filter(e => (e.seq ?? 0) > through))
  }

  measure(start: number, heights: number[]) {
    let changed = false
    for (let i = start; i < this.length; i++) {
      const item = this.at(i)
      const height = heights[i - start]
      if (height && item.height !== height) {
        item.height = height
        changed = true
      }
      if (changed && i > 0) item.offset = this.at(i - 1).offset + this.at(i - 1).height
      if (!changed && i - start >= heights.length) break
    }
    return changed
  }
}
