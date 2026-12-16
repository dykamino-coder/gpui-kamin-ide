// Transcript rules both clients apply the same way: which rows the chat keeps,
// how a streamed delta patches a row, and how agent transcripts are bounded.

/** Which transcript rows the chat keeps. Shared by the host replay tail and
 *  the webview store so that they agree on what a "row" of chat history is.
 *
 *  `user` / `assistant` / `system` / `attachment` are what the chat renders.
 *  `mode` / `permission-mode` feed the permissions dropdown and
 *  `queue-operation` reconstructs the pending queue. They render nothing, but
 *  they are read.
 *
 *  Everything else (`cost-state`, `atis-latch`, `tools-used`, `api-request*`,
 *  titles, snapshots, …) is bookkeeping that the chat never reads. An allowlist,
 *  because a denylist only knows the types that existed when it was written:
 *  newer rows got through, took window slots and replay-tail slots, and a
 *  bookkeeping-heavy transcript tail left the chat with nothing to show. */

export const CHAT_STORED_ENTRY_TYPES: ReadonlySet<string> = new Set([
  'user', 'assistant', 'system', 'attachment',
  'mode', 'permission-mode', 'queue-operation',
])

export function isChatStoredEntry(entry: { type?: unknown } | null | undefined): boolean {
  return typeof entry?.type === 'string' && CHAT_STORED_ENTRY_TYPES.has(entry.type)
}

/** Retire orphaned text after the same inactivity window on host and renderer. */
export const STREAM_STUB_TTL_MS = 20_000

/** Shared by the authoritative client cache and its disposable UI projection. */
export interface StreamingTextDelta {
  msgId: string
  blockIdx: number
  appendText: string
  kind: 'text' | 'thinking'
}

export function appendStreamingText(entry: any, delta: StreamingTextDelta): boolean {
  if (entry?.__streaming !== true || entry.message?.id !== delta.msgId ||
      !Number.isSafeInteger(delta.blockIdx) || delta.blockIdx < 0 || typeof delta.appendText !== 'string') return false
  const content = entry.message?.content
  if (!Array.isArray(content)) return false
  const block = content[delta.blockIdx]
  if (delta.kind === 'text' && block?.type === 'text') block.text = (block.text ?? '') + delta.appendText
  else if (delta.kind === 'thinking' && block?.type === 'thinking') block.thinking = (block.thinking ?? '') + delta.appendText
  else return false
  return true
}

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
