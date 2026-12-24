import type { ChatHistoryStore } from './chat-history-store.js'
import { recentToolUsage } from '../session/recent-tool-usage.js'
import { byteLength } from './transcript-storage.js'
import { TRANSCRIPT_ROWS, TRANSCRIPT_ROWS_SLACK, trimJsonlCache } from './transcript-trim.js'

// What the chats of one host hold of their transcripts in memory. A chat past
// its own share lets its oldest records go; past the common one, the chat heard
// from least recently goes first, down to a tail its view can open with. A
// record goes only after the copy on disk has it, where there is such a copy.
// Sizes are counted once, as a record arrives.

const MB = 1024 * 1024
export const TRANSCRIPT_MEMORY = { chat: 16 * MB, total: 64 * MB, tail: 2 * MB }
/** Trim in blocks: past a limit by an eighth, back to the limit. */
const past = (bytes: number, limit: number) => bytes > limit + limit / 8

/** Bytes each chat holds; the order is recency. */
const chats = new Map<ChatHistoryStore, number>()
const sizes = new WeakMap<object, number>()
let total = 0

function sizeOf(row: object): number {
  let size = sizes.get(row)
  if (size === undefined) sizes.set(row, (size = byteLength(JSON.stringify(row))))
  return size
}

function hold(chat: ChatHistoryStore, bytes: number): void {
  total += bytes - (chats.get(chat) ?? 0)
  if (bytes > 0) chats.set(chat, bytes)
  else chats.delete(chat)
}

/** Bytes of transcript held in memory by one chat, or by all of them. */
export const heldTranscript = (chat?: ChatHistoryStore): number => (chat ? (chats.get(chat) ?? 0) : total)

export function recordsAdded(chat: ChatHistoryStore, added: readonly object[]): void {
  const bytes = added.reduce((sum, row) => sum + sizeOf(row), heldTranscript(chat))
  hold(chat, 0)
  hold(chat, bytes)
  if (chat.cachedJsonlEntries.length >= TRANSCRIPT_ROWS + TRANSCRIPT_ROWS_SLACK) letGo(chat, TRANSCRIPT_ROWS, Infinity)
  keepWithinLimits(chat)
}

export function recordsCleared(chat: ChatHistoryStore): void {
  hold(chat, 0)
  chat.trimmed = false
}

export function keepWithinLimits(chat: ChatHistoryStore): void {
  const limits = TRANSCRIPT_MEMORY
  if (past(heldTranscript(chat), limits.chat)) void shrink(chat, limits.chat)
  if (!past(total, limits.total)) return
  let excess = total - limits.total
  const tail = Math.min(limits.tail, limits.total / chats.size)
  for (const [other, bytes] of chats) {
    if (excess <= 0) break
    const target = other.shrinking ?? Math.max(tail, bytes - excess)
    if (other.replaying || target >= bytes) continue
    excess -= bytes - target
    void shrink(other, target)
  }
}

/** During a replay nothing goes by size: its records reach the disk copy at the
 *  end, and a gap in them would keep the copy behind. */
async function shrink(chat: ChatHistoryStore, target: number): Promise<void> {
  if (chat.replaying || chat.shrinking !== undefined) return
  const { cachedJsonlEntries: cache, mirror, mirrorHead } = chat
  chat.shrinking = target
  // Also catches up a copy that stopped behind a slow disk.
  if (mirror && mirrorHead) await mirror.rewriteInOrder(cache, mirrorHead)
  chat.shrinking = undefined
  if (cache === chat.cachedJsonlEntries && !chat.replaying) letGo(chat, Infinity, target)
}

function letGo(chat: ChatHistoryStore, rows: number, bytes: number): void {
  chat.todos.settle?.()
  const dropped = trimJsonlCache(chat.cachedJsonlEntries, rows, bytes, sizeOf)
  if (!dropped.size) return
  chat.chatWindow.forget(dropped)
  chat.toolOrder = undefined
  chat.trimmed = true
  hold(chat, [...dropped].reduce((left, row) => left - sizeOf(row), heldTranscript(chat)))
}

type Row = { type?: string; _pos?: number; message?: { content?: unknown } }
const PAGE = 500
const calls = (rows: readonly Row[]): number =>
  rows.reduce((n, { type, message }) => n + (type === 'assistant' ? (message!.content as unknown[]).length : 0), 0)

/** The newest `max` calls of a tool with their results. Those no longer in
 *  memory are read back from the disk copy, a page at a time. */
export async function toolUsageHistory(this: ChatHistoryStore, toolName: string, max = 60): Promise<unknown[]> {
  const cache = this.cachedJsonlEntries as Row[]
  let found = this.toolUsageEntries(toolName, max) as Row[]
  const { mirror } = this
  if (!this.trimmed || !mirror) return found
  let before = cache.reduce((min, { _pos }) => Math.min(min, _pos ?? Infinity), Infinity)
  // Results follow their calls: a page's calls may be answered in the next one.
  let later = cache
  for (let read = 0; read < TRANSCRIPT_ROWS && before < Infinity && calls(found) < max; read += PAGE) {
    const page = (await mirror.readRange(before, PAGE).catch(() => [])) as Row[]
    if (this.cachedJsonlEntries !== cache) return this.toolUsageEntries(toolName, max)
    if (!page.length) break
    const answers = later.filter((row) => row.type === 'user')
    found = [...recentToolUsage([...page, ...answers], toolName, max - calls(found), null), ...found]
    before = page[0]!._pos!
    later = page
  }
  return found
}
