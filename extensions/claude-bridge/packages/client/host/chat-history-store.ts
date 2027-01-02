import type { ClientMessage } from '../session/client-frames.js'
import {
  segmentRequest,
  type HistoryCursor
} from '../session/history.js'
import { SOCKET_OPEN } from '../transport/socket.js'
import type { HistoryRange } from '../session/history-range.js'
import { cacheReorderIfNeeded } from '../session/jsonl-cache-order.js'
import { recentToolUsage } from '../session/recent-tool-usage.js'
import { newId } from '../session/util.js'
export interface HistoryTodos {
  historyChanged(reset?: boolean): void
  restoreMirror(records: SentRecord[]): void
  /** Older records are about to go: keep what was read from them. */
  settle?(): void
}
export interface HistorySocket { readyState: number; pause(): void; resume(): void }
import { MIRROR_PAINT_RECORDS, ensureMirror, getMirrorCursor, loadOlderPage, memoryReaches, readMessagesSince, replayFromMirror } from './chat-history-mirror.js'
import { keepWithinLimits, recordsAdded, recordsCleared, toolUsageHistory } from './chat-history-memory.js'
import { getViewSnapshot, replayJsonlToRenderer, type ViewSnapshot } from './chat-history-replay.js'
import { ChatReplayWindow, REPLAY_TAIL_MAX } from '../session/chat-replay-window.js'
import { EntryKeyIndex } from '../session/entry-key-index.js'
import { JsonlBatcher } from './jsonl-batcher.js'
import { LiveStreamCache } from './live-stream-cache.js'
import { mergeSegmentIndex, noSegmentIndex, type CachedSegmentIndex } from '../session/segment-index-cache.js'
import { SubagentCache } from './subagent-cache.js'
import type { SentRecord } from '../session/sent-record.js'
import type { HistoryPartial, JsonlStatus } from '../session/transcript-model.js'
import { TabPermissions } from '../session/tab-permissions.js'
import type { TabPort } from '../session/tab-ports.js'
import { TranscriptDownload, type DownloadResult } from './transcript-download.js'
import { TranscriptMirror } from './transcript-mirror.js'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type { SessionUsage } from '@kamin/bridge-contracts/types'
import type { ConversationCostTotals } from '@kamin/bridge-contracts/conversation-cost'

export interface HistoryHost {
  port: TabPort
  permissions: TabPermissions
  state(): { status: string }
  conversationId(): string | null
  identityHeld(): boolean
  disposed(): boolean
  rendererMuted(): boolean
  socket(): HistorySocket | null
  todos(): HistoryTodos
  sendRaw(msg: ClientMessage): void
  replayHandoff(): void
  /** Asks the server for a page of a chat without a session; false: it cannot be asked. */
  askStored?(request: ClientMessage): Promise<boolean>
  /** What is held here may lack rows of the server. */
  partial?(): HistoryPartial | undefined
}
export class ChatHistoryStore {
  constructor(readonly host: HistoryHost) { this.batcher = new JsonlBatcher(this.window, this.tabId) }
  get window() { return this.host.port.window() }
  get tabId() { return this.host.port.tabId() }
  get state() { return this.host.state() }
  get conversationId() { return this.host.conversationId() }
  get identityHold() { return this.host.identityHeld() }
  get disposed() { return this.host.disposed() }
  get rendererMuted() { return this.host.rendererMuted() }
  get ws() { return this.host.socket() }
  get todos() { return this.host.todos() }
  get permissionResetNotice() { return this.host.permissions.permissionResetNotice }
  permissionNotice() { return this.host.permissions.permissionNotice() }
  lastUsage: SessionUsage | undefined
  lastCost: ConversationCostTotals | undefined
  cachedJsonlEntries: SentRecord[] = []
  cachedSubagentEntries = new SubagentCache()
  readonly jsonlKeys = new EntryKeyIndex()
  readonly chatWindow = new ChatReplayWindow<SentRecord>()
  toolOrder?: number[] | null | undefined
  trimmed = false // older records left memory
  replaying = false // history is arriving; the disk copy gets it at the end
  shrinking?: number | undefined // the size a trim under way leaves
  cachedJsonlStatus: JsonlStatus | null = null
  lastSegmentIndex: CachedSegmentIndex | null = null
  readonly streams = new LiveStreamCache()
  batcher: JsonlBatcher
  readonly download = new TranscriptDownload(
    (msg) => this.host.sendRaw(msg),
    (p) => emitPageEvent(this.window.webContents, 'jsonl:download-progress', this.tabId, p),
  )
  mirror: TranscriptMirror | null = null
  rowless: TranscriptMirror | null = null // the copy, if nothing in it is a row of the chat
  mirrorHead: string | null = null
  copyBefore?: number | undefined // where the copy ended when the server was asked for the rest
  // A new file or conversation invalidates every page cursor, even on views that missed the reset.
  historyId = newId()
  selectedSubagent: string | null = null

  getViewSnapshot(maxRecords = 200): ViewSnapshot { return getViewSnapshot.call(this, maxRecords) }

  replayJsonlToRenderer(opts: { opening?: boolean; mirrorPainted?: boolean; to?: (channel: string, ...args: unknown[]) => void } = {}): void { return replayJsonlToRenderer.call(this, opts) }

  async replayFromMirror(
    maxRecords = MIRROR_PAINT_RECORDS,
    to?: (channel: string, ...args: unknown[]) => void,
  ): Promise<number> { return replayFromMirror.call(this, maxRecords, to) }

  memoryReaches(copyEnd: number): boolean { return memoryReaches.call(this, copyEnd) }

  ensureMirror(): void { return ensureMirror.call(this) }

  async getMirrorCursor(): Promise<HistoryCursor | null> { return getMirrorCursor.call(this) }

  async readMessagesSince(since: number): Promise<unknown[]> { return readMessagesSince.call(this, since) }

  async loadOlderPage(beforePos: number, count: number, range?: HistoryRange): Promise<void> { return loadOlderPage.call(this, beforePos, count, range) }

  emptyBeforeFirstTurn(streams: number): boolean {
    return !this.conversationId && !this.cachedJsonlEntries.length && !this.cachedSubagentEntries.size &&
      !this.lastSegmentIndex && streams === 0
  }

  getChatEntries(maxRecords = 200): SentRecord[] {
    const count = Math.max(1, Math.min(REPLAY_TAIL_MAX, maxRecords))
    const entries = this.chatWindow.tail(count)
    if (this.permissionResetNotice) entries.push(...this.permissionNotice())
    return entries
  }

  stopImageProgress(): void {
    if (!this.streams.imageProgress?.__streaming) return
    this.streams.set({ __imageGeneration: true, __streaming: false }, this.rendererMuted)
    if (!this.rendererMuted && !this.window.isDestroyed()) emitPageEvent(this.window.webContents, 'streaming-entry', this.tabId, this.streams.imageProgress)
  }

  clearJsonlCache(): void {
    this.historyId = newId()
    if (!this.disposed) this.stopImageProgress()
    this.jsonlKeys.reset()
    this.chatWindow.reset()
    this.todos.historyChanged(true)
    this.toolOrder = undefined
    this.cachedJsonlEntries = []
    this.copyBefore = undefined
    recordsCleared(this)
    this.cachedSubagentEntries.clear()
    this.cachedJsonlStatus = null
    this.streams.clearText()
  }

  /** What the host has of the chat, in the order of the chat. */
  orderedEntries(): readonly SentRecord[] {
    const rows = this.cachedJsonlEntries
    return cacheReorderIfNeeded(rows)?.map((at) => rows[at]!) ?? rows
  }

  toolUsageEntries(toolName: string, max = 60): unknown[] {
    if (this.toolOrder === undefined) this.toolOrder = cacheReorderIfNeeded(this.cachedJsonlEntries) ?? null
    return recentToolUsage(this.cachedJsonlEntries, toolName, max, this.toolOrder)
  }

  async toolUsageHistory(toolName: string, max = 60): Promise<unknown[]> { return toolUsageHistory.call(this, toolName, max) }

  resendUsage(to?: (channel: string, ...args: unknown[]) => void): void {
    try {
      if (to) {
        if (this.lastUsage) to('session:usage', this.tabId, this.lastUsage)
        if (this.lastCost) to('session:cost', this.tabId, this.lastCost)
        return
      }
      if (this.lastUsage) emitPageEvent(this.window.webContents, 'session:usage', this.tabId, this.lastUsage)
      if (this.lastCost) emitPageEvent(this.window.webContents, 'session:cost', this.tabId, this.lastCost)
    } catch {
      // No page to show it: the next replay brings it.
    }
  }

  loadBoundaries(): void {
    const index = this.lastSegmentIndex ?? noSegmentIndex(this.emptyBeforeFirstTurn(this.streams.snapshot().length))
    emitPageEvent(this.window.webContents, 'jsonl:boundaries-result', this.tabId, index)
  }

  loadSegment(fromTs: string, toTs: string): void {
    const request = segmentRequest(fromTs, toTs)
    if (this.ws || !this.host.askStored) this.host.sendRaw(request)
    else void this.host.askStored(request)
  }

  selectSubagent(agentId: string | null): void {
    this.selectedSubagent = agentId
    this.host.sendRaw({ type: 'jsonl:subagent-select', agentId })
  }

  requestJsonlDownload(target: string, agentId?: string): Promise<DownloadResult> {
    if (this.identityHold || this.ws?.readyState !== SOCKET_OPEN)
      return Promise.resolve({ error: 'Connect to the session before downloading its transcript' })
    return this.download.request(target, agentId, this.ws)
  }

  noteTranscriptFingerprint(head: string): void {
    // Records only start being mirrored once we know WHICH file they belong
    // to — a copy with no identity could never be proven a prefix later, so
    // writing it would be wasted disk.
    this.mirrorHead = head
    this.ensureMirror()
    // The history that streamed BEFORE this point (a resumed session's whole
    // transcript) was never mirrored — the append path was gated on this very
    // head. Write it down now, in file order, so the windowed store can
    // scroll it back after eviction instead of losing it. Idempotent on a
    // lived-from-start session: its first replay-complete has an empty cache,
    // so this no-ops and live appends build the mirror as before.
    if (this.cachedJsonlEntries.length > 0) {
      void this.mirror?.rewriteInOrder(
        this.cachedJsonlEntries,
        head,
      )
    }
  }

  pushJsonlCache(entries: SentRecord[], replay?: boolean): void {
    if (replay) this.replaying = true
    const added = this.jsonlKeys.appendNew(this.cachedJsonlEntries, entries)
    if (added.length) {
      this.chatWindow.append(added)
      this.toolOrder = undefined
      this.todos.historyChanged()
    }
    // Append only live rows. Replay arrives tail-first, so advancing the cursor
    // here would lose earlier rows on restart. replayComplete uses rewriteInOrder.
    if (!replay && this.mirrorHead) {
      // Queued work belongs to this cache even if the tab changes conversation.
      const held = this.cachedJsonlEntries
      this.ensureMirror()
      void this.mirror?.append(entries, this.mirrorHead, () => held)
    }
    if (added.length) recordsAdded(this, added)
  }

  setStatus(status: JsonlStatus): void {
    this.cachedJsonlStatus = status
    if (!status.replayComplete) return
    this.replaying = false
    keepWithinLimits(this)
  }

  setSegmentIndex(index: CachedSegmentIndex | null): void {
    // Count-only updates omit unchanged agent metadata. Keep it for a newly opened panel.
    this.lastSegmentIndex = mergeSegmentIndex(this.lastSegmentIndex, index)
  }

  onSessionStarted(_frame?: unknown): void {
    if (this.selectedSubagent) this.host.sendRaw({ type: 'jsonl:subagent-select', agentId: this.selectedSubagent })
  }
  /** The tab left its conversation for another (a new one, or a changed id):
   *  drop the old transcript at once. The mirror is closed, not reset (the
   *  stored copy stays on disk); the records, pages, pending batch and segment
   *  index go, and attached views hear the boundary before any new record. */
  /** `left`: what the chat shows belongs to another conversation from here on. */
  resetForNewConversation(left: boolean): void {
    void this.mirror?.close()
    this.mirror = null
    this.mirrorHead = null
    this.clearJsonlCache()
    this.lastSegmentIndex = null
    this.batcher.clear()
    if (!this.disposed && !this.window.isDestroyed())
      emitPageEvent(this.window.webContents, 'jsonl-status', this.tabId, { status: 'searching', compacted: true, ...(left ? { left: true } : {}) })
  }
}
export type { HistoryRange } from '../session/history-range.js'
