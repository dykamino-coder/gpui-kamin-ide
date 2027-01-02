import {
  olderPageRequest,
  segmentRequest,
  type HistoryCursor
} from '../session/history.js'
import { mainPromptText, promptEnding, type QueueEntry } from '@kamin/bridge-submissions'
import { transcriptStorage } from './transcript-storage.js'
import { REPLAY_TAIL_MAX } from '../session/chat-replay-window.js'
import { heldPage } from './opening-history.js'
import type { SentRecord } from '../session/sent-record.js'
import { isChatStoredEntry } from '../session/chat-stored-entries.js'
import type { ChatHistoryStore, HistoryRange } from './chat-history-store.js'
import { TranscriptMirror } from './transcript-mirror.js'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { errorText } from '@kamin/bridge-contracts/error-text'
export const MIRROR_PAINT_RECORDS = 200

export async function replayFromMirror(this: ChatHistoryStore, maxRecords = MIRROR_PAINT_RECORDS, to?: (channel: string, ...args: unknown[]) => void): Promise<number> {
  this.ensureMirror()
  const { mirror, conversationId } = this
  if (!mirror) return 0
  const stale = () => mirror !== this.mirror || conversationId !== this.conversationId
  const cursor = await mirror.readCursor()
  if (!cursor || stale() || this.memoryReaches(cursor.pos)) return 0
  const records = await mirror.readTail(maxRecords, isChatStoredEntry)
  this.rowless = records.length ? null : mirror
  if (!records.length || stale() || this.memoryReaches(cursor.pos)) return 0
  this.todos.restoreMirror(records as SentRecord[])
  if (to) to('jsonl-entries', this.tabId, records)
  else emitPageEvent(this.window.webContents, 'jsonl-entries', this.tabId, records)
  return records.length
}

/** Memory has what a page first shows: rows from before the end of the copy, or as many as the copy would give. */
export function memoryReaches(this: ChatHistoryStore, copyEnd: number): boolean {
  // The copy took in the rows that followed it, and grew.
  const end = Math.min(copyEnd, this.copyBefore ?? copyEnd)
  let rows = 0
  return this.cachedJsonlEntries.some((entry: { _pos?: unknown }) =>
    isChatStoredEntry(entry as { type?: unknown }) && typeof entry._pos === 'number' && (entry._pos < end || ++rows >= MIRROR_PAINT_RECORDS))
}

/** Where the copy on this computer ends, if it has rows of the chat that memory lacks: the server sends only what follows. */
export function copyEnd(history: ChatHistoryStore): number | undefined {
  const { mirror, copyBefore } = history
  if (mirror?.end === undefined || mirror === history.rowless || history.memoryReaches(mirror.end)) return undefined
  return Math.min(mirror.end, copyBefore ?? mirror.end)
}

export function ensureMirror(this: ChatHistoryStore): void {
  const dir = transcriptStorage().cacheDirectory()
  // While held, the live session is NOT the stored conversation: mirroring it
  // under the stored id would corrupt that conversation's local copy.
  if (!dir || !this.conversationId || (this.mirror && !this.mirror.ended) || this.identityHold) return
  try {
    const root = transcriptStorage().join(dir, 'transcripts')
    transcriptStorage().makeDirectory(root)
    this.mirror = new TranscriptMirror(root, this.conversationId)
  } catch {
    this.mirror = null // no local copy this run; the session is unaffected
  }
}

export async function getMirrorCursor(this: ChatHistoryStore): Promise<HistoryCursor | null> {
  this.ensureMirror()
  const cursor = await this.mirror?.readCursor()
  // The server is asked for what follows; with rows in memory it was asked before.
  if (cursor && !this.cachedJsonlEntries.length) this.copyBefore = cursor.pos
  return cursor ?? null
}

/** A row that can say what became of a message: the message as the CLI stored it, or its refusal. */
const settlesMessage = (row: { type?: unknown }): boolean =>
  mainPromptText(row as QueueEntry) !== undefined || promptEnding(row as QueueEntry) !== undefined

export async function readMessagesSince(this: ChatHistoryStore, since: number): Promise<unknown[]> {
  this.ensureMirror()
  const { mirror, conversationId } = this
  if (!mirror || !(await mirror.readCursor()) || mirror !== this.mirror) return []
  const rows = await mirror.readSince(since, settlesMessage)
  return mirror === this.mirror && conversationId === this.conversationId ? rows : []
}

export async function loadOlderPage(this: ChatHistoryStore, beforePos: number, count: number, range?: HistoryRange): Promise<void> {
  const fromTs = range?.fromTs ?? '', toTs = range?.toTs ?? ''
  const request = olderPageRequest(beforePos, range)
  const again = () => void this.loadOlderPage(beforePos, count, range)
  if (this.asks.ready()) return this.asks.ask(request, again)
  if (!range) {
    const records = heldPage(this.getChatEntries(REPLAY_TAIL_MAX), beforePos, count)
    if (records) {
      emitPageEvent(this.window.webContents, 'jsonl:older-page', this.tabId, { beforePos, records, fromTs, toTs })
      return
    }
    this.ensureMirror()
  }
  const mirror = this.mirror, conversation = this.conversationId
  // Offline, an empty page is not the start of the history: the mirror may
  // not hold that range, or cannot be read. Say so, and the chat asks again.
  let records: unknown[] = []
  try {
    // The local tail has no authoritative compact boundaries.
    if (!range) records = (await mirror?.readRange(beforePos, count)) ?? []
  } catch (error) {
    console.warn(`[transcript-mirror] older page unreadable: ${errorText(error)}`)
  }
  const kept = () => !this.disposed && this.mirror === mirror && this.conversationId === conversation
  if (!kept()) return
  if (!records.length && beforePos > 0) {
    // The session is on its way, or came during the read.
    if (this.ws && !this.identityHold) return this.asks.ask(request, again)
    if (await this.host.askStored?.(request) || !kept()) return
  }
  emitPageEvent(this.window.webContents, 'jsonl:older-page', this.tabId, {
    beforePos,
    records,
    ...(records.length === 0 && beforePos > 0 ? { unavailable: true } : {}),
    fromTs, toTs,
  })
}

export function loadSegment(this: ChatHistoryStore, fromTs: string, toTs: string): void {
  const request = segmentRequest(fromTs, toTs)
  if (this.ws || !this.host.askStored) this.asks.ask(request, () => this.loadSegment(fromTs, toTs))
  else void this.host.askStored(request)
}
