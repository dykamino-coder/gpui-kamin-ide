import { CircularBuffer } from '@kamin/bridge-contracts/circular-buffer'

export interface MonitorLine {
  seq: number
  ts: number
  stream: 'stdout' | 'stderr' | 'meta'
  text: string
}

/** @lintignore Part of the onMonitorError contract in webview/shared/types.ts. */
export interface MonitorError {
  tabId: string
  pluginId: string
  monitorName: string
  error: string
}

// Even escaped control characters (six bytes each) fit the transport frame.
const MAX_CHARS = 1024 * 1024
export class MonitorLog {
  private rows = new CircularBuffer<MonitorLine>(200)
  private chars = 0
  private last = 0

  add(entry: MonitorLine): void {
    if (entry.seq <= this.last) return
    this.last = entry.seq
    if (entry.text.length > MAX_CHARS) entry = { ...entry, text: entry.text.slice(0, MAX_CHARS) }
    while (this.rows.isFull || (this.rows.length && this.chars + entry.text.length > MAX_CHARS)) {
      this.chars -= this.rows.shift()!.text.length
    }
    this.rows.add(entry)
    this.chars += entry.text.length
  }

  /** Live output may already be included in the requested history. */
  prependHistory(history: MonitorLine[]): void {
    const live = this.toArray()
    this.rows.clear()
    this.chars = this.last = 0
    for (const row of history) this.add(row)
    for (const row of live) this.add(row)
  }

  toArray(): MonitorLine[] { return this.rows.toArray() }
}
