/** Shared by the host ring and the Customize panel. */
export const LOG_CAPACITY = 500

export interface LogEntry {
  /** Absent on hosts predating sequenced log snapshots. */
  seq?: number
  ts: number
  level: 'error' | 'warn' | 'info'
  source: string
  message: string
  stack?: string
}
