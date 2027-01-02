import type { EarlierPrompts } from './input-prompts.js'

/** A disconnected chat shows the copy on this computer, and the server may hold more: it did not answer, or is asked again. */
export type HistoryPartial = 'unread' | 'reading'

/** The transcript watcher's progress and history cursor. */
export interface JsonlStatus {
  status: 'searching' | 'watching' | 'error' | 'offline'
  /** Offline on purpose (a restored chat connects when the user acts): the history comes then. */
  historyOffline?: boolean
  historyPartial?: HistoryPartial | undefined
  filePath?: string | undefined
  error?: string | undefined
  /** True when watcher switched to a new JSONL file (compaction/new conversation).
   * Renderer should clear existing entries for this tab. */
  compacted?: boolean | undefined
  /** With compacted: the chat went on to another conversation, not to the next journal of this one. */
  left?: boolean
  /** True when all historical JSONL entries have been sent (replay phase is done).
   * Renderer can now distinguish historical agents from live ones. */
  replayComplete?: boolean
  /** Before the rows of a replay and with its end: the server sends what
   *  follows this offset, the end of the copy on this computer. The rows of
   *  the copy come with the answer to a page's request. */
  copyEnd?: number
  /** To the page that asked for the history of a chat: what this computer has of it is sent. */
  answered?: boolean
  /** A complete local replay follows in several frames. Draw it as one. */
  opening?: boolean
  /** Agent replay events from before a verified opening window. */
  earlierAgents?: unknown[]
  earlierPrompts?: EarlierPrompts
  /** The host checked that no earlier record contributes to session cost. */
  noUsageBefore?: number
  /** Fingerprint of the transcript file at replay-complete: the hash of its
   *  first KB and its size. A client that mirrors the transcript stores these
   *  with its copy and offers them back next launch, so the server can tell a
   *  still-valid prefix from a rewritten file. */
  fileHead?: string
  fileSize?: number
  /** Live replay progress, sent per batch while the historical transcript
   *  streams. `sent`/`total` are BYTES of the file (not record counts), so a
   *  client can show "loading history … N%". Absent once replay completes. */
  replayProgress?: { sent: number; total: number } | undefined
  /** Sent with replayComplete so the rail can represent segments outside
   *  the local window. counts[0] precedes the first compaction, and
   *  counts[k+1] follows boundaries[k]. */
  segmentIndex?: { boundaries: { ts: string }[]; counts: number[] }
  /** The host has no such tab: no history will come. */
  unknownTab?: boolean
}
