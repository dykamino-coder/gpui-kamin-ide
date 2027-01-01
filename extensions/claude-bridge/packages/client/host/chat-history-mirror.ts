import {
  olderPageRequest,
  type HistoryCursor
} from '../session/history.js'
import { mainPromptText, promptEnding, type QueueEntry } from '@kamin/bridge-submissions'
import { transcriptStorage } from './transcript-storage.js'
import { SOCKET_OPEN } from '../transport/socket.js'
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
  if (!cursor || stale() || this.memoryReaches()) return 0
  const records = await mirror.readTail(maxRecords, isChatStoredEntry)
  this.rowless = records.length ? null : mirror
  if (!records.length || stale() || this.memoryReaches()) return 0
  this.todos.restoreMirror(records as SentRecord[])
  if (to) to('jsonl-entries', this.tabId, records)
  else emitPageEvent(this.window.webContents, 'jsonl-entries', this.tabId, records)
  return records.length
}

/** Memory has the newest rows of the copy without reading it: rows from before it
 *  was continued here, or a whole page of later ones. The end of the copy tells
 *  nothing: it moves on with each row that comes. */
export function memoryReaches(this: ChatHistoryStore): boolean {
  const kept = this.mirror?.kept
  if (kept === undefined || this.trimmed) return true
  let later = 0
  return this.cachedJsonlEntries.some((entry: { _pos?: unknown }) =>
    isChatStoredEntry(entry as { type?: unknown }) && typeof entry._pos === 'number' &&
    (entry._pos < kept || ++later >= MIRROR_PAINT_RECORDS))
}

/** Where the rows end that only the copy on this computer has: the server sends what follows. */
export function copyEnd(history: ChatHistoryStore): number | undefined {
  const { mirror } = history
  return !mirror || mirror === history.rowless || history.memoryReaches() ? undefined : mirror.kept
}

export function ensureMirror(this: ChatHistoryStore): void {
  const dir = transcriptStorage().cacheDirectory()
  // While held, the live session is NOT the stored conversation: mirroring it
  // under the stored id would corrupt that conversation's local copy.
  if (!dir || !this.conversationId || (this.mirror && !this.mirror.ended) || this.identityHold) return
  try {
    const root = transcriptStorage().join(dir, 'transcripts')
    transcriptStorage().makeDirectory(root)
    const kept = this.mirror?.kept // memory outlives the session that ended
    this.mirror = new TranscriptMirror(root, this.conversationId)
    this.mirror.kept = kept
  } catch {
    this.mirror = null // no local copy this run; the session is unaffected
  }
}

export async function getMirrorCursor(this: ChatHistoryStore): Promise<HistoryCursor | null> {
  this.ensureMirror()
  const cursor = await this.mirror?.readCursor()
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
  if (this.ws?.readyState === SOCKET_OPEN) {
    this.host.sendRaw(olderPageRequest(beforePos, range))
    return
  }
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
  if (!records.length && beforePos > 0 && (await this.host.askStored?.(olderPageRequest(beforePos, range)) || !kept())) return
  emitPageEvent(this.window.webContents, 'jsonl:older-page', this.tabId, {
    beforePos,
    records,
    ...(records.length === 0 && beforePos > 0 ? { unavailable: true } : {}),
    fromTs, toTs,
  })
}
