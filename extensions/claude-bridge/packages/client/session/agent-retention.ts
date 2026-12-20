interface TranscriptRow {
  _pos?: number
  timestamp?: string
}

// Source offsets survive reconnects. Legacy records without an offset use
// canonical timestamps, or stable arrival order when neither is available.
export function compareAgentRows(a?: TranscriptRow | null, b?: TranscriptRow | null): number {
  if (typeof a?._pos === 'number' && typeof b?._pos === 'number') return a._pos - b._pos
  if (a?.timestamp && b?.timestamp) return String(a.timestamp).localeCompare(String(b.timestamp))
  return 0
}

// A full window cannot retain anything strictly older than its first row.
export function agentReplayFloor(rows: readonly TranscriptRow[], limit: number): number {
  return rows.length >= limit ? (rows[0]?._pos ?? -Infinity) : -Infinity
}

// Recent transcript windows only. The source file remains available for export.
export const AGENT_RETENTION = { entries: 600, slots: 64, slotBytes: 4 * 1024 * 1024, totalBytes: 32 * 1024 * 1024 }
