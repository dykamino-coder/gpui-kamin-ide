import type { StreamingTextDelta } from './streaming-delta.js'
import type { StreamingStatus } from './jsonl-types.js'
import type { HistoryRange } from './history-range.js'
import type { JsonlStatus } from './jsonl-types.js'

/** The transcript: live entries and streaming, replay, older pages, compact segments, downloads and running commands. */
export interface HistoryApi {
  // ─── JSONL Viewer (per-tab) ──────────────────────────
  /** Live text override by journal UUID. Never part of history or model context. */
  onMessageDisplay?(cb: (tabId: string, messageId: string, displayContent: string) => void): () => void
  onJsonlEntries(cb: (tabId: string, entries: any[]) => void): () => void
  onJsonlStatus(cb: (tabId: string, status: JsonlStatus & { historyId?: string }) => void): () => void
  /** Rows of these chats did not reach this page (it was hidden, or refused
   *  them): what it holds of them is old. It asks for one when it shows it.
   *  due: the one it shows comes by itself. */
  onRowsMissed?(cb: (tabIds: string[], due?: boolean) => void): () => void
  onJsonlSubagentEntries(cb: (tabId: string, agentName: string, entries: any[], agentId?: string) => void): () => void
  // ─── Live MITM streaming (replaces by message.id) ────
  onStreamingEntry?(cb: (tabId: string, entry: any) => void): () => void
  /** Incremental text/thinking append between boundary snapshots (protocol>=1). */
  onStreamingDelta?(cb: (tabId: string, delta: StreamingTextDelta) => void): () => void
  /** Provider retries while the current turn is running. */
  onStreamingStatus?(cb: (tabId: string, info: StreamingStatus) => void): () => void
  // ─── JSONL Replay (after renderer reload) ────────────
  /** `tabId` replays just that session (a background tab refilling after memory
   *  eviction); omitted replays every open tab (renderer lost everything). */
  requestJsonlReplay(tabId?: string, purpose?: 'open'): void
  /** Report which tab the chat is actually SHOWING (the switch-sync gap signal), and after which switch of the host. */
  reportBoundTab?(tabId: string, seq?: number, generation?: number): void
  /** Read backwards from an exclusive byte offset. Each view supplies its own
   *  archive range, omitted for live history. Offline reads use the live mirror. */
  loadOlderPage(tabId: string, beforePos: number, count: number, range?: HistoryRange): void
  /** Rows in file order. Empty pages may advance nextPos past skipped lines.
   *  An unavailable page can be retried at the same cursor. */
  onOlderPage(cb: (tabId: string, p: Partial<HistoryRange> & { beforePos: number; nextPos?: number | undefined; records: any[]; unavailable?: boolean }) => void): () => void
  /** Ask for the cached server index, including segments outside the live window. */
  requestBoundaries(tabId: string): void
  onBoundaries(cb: (tabId: string, p: { boundaries: { ts: string }[]; counts: number[]; left?: [number, number][] }) => void): () => void
  /** Load one archived compact segment by TIMESTAMP range [fromTs, toTs) from the
   *  server (empty toTs = to newest). Answer on `onSegmentPage`; the renderer
   *  REPLACES its window with these records. */
  loadSegment(tabId: string, fromTs: string, toTs: string): void
  selectSubagent(tabId: string, agentId: string | null): void
  onSegmentPage(cb: (tabId: string, p: { fromTs: string; toTs: string; records: any[] }) => void): () => void
  /** Chunked-download progress for the session transcript. */
  onJsonlDownloadProgress(cb: (tabId: string, p: { received: number; total: number }) => void): () => void
  onJsonlDownloadAllProgress(
    cb: (p: { fileIndex: number; fileTotal: number; conversationId: string; bytes: number; size: number }) => void,
  ): () => void
  // ─── JSONL Download ───────────────────────────────────
  commandAction(tabId: string, action: 'list' | 'stop' | 'output' | 'clear', id?: string): void
  onCommandsSnapshot(callback: (tabId: string, snapshot: import('./commands.js').CommandSnapshot) => void): () => void
  onCommandOutput(callback: (tabId: string, result: { id: string; output: string }) => void): () => void
  downloadJsonl(tabId: string, agentId?: string): Promise<{ success: boolean; filePath?: string; error?: string }>
  /** Bulk export: pick a folder, then download EVERY transcript tied to the
   *  current token into it, each pulled in byte-range batches. Progress rides
   *  onJsonlDownloadAllProgress. */
  downloadAllJsonl(): Promise<{
    success: boolean
    dir?: string
    count?: number
    error?: string
  }>
  /** Save the session diagnostic JSON to a user-chosen file (was clipboard-only:
   *  a big session's dump is megabytes, which the clipboard handles badly and a
   *  bug report can't carry). */
  saveSessionDiag(fileName: string, content: string): Promise<{ success: boolean; filePath?: string; error?: string }>
}
