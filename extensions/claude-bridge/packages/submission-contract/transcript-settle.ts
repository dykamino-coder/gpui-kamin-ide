// The receipt <-> transcript transitions every client shares: a transcript row
// settles a pending receipt (by its stored UUID, or by text where the server
// can no longer settle it), and a local queue item leaves the queue once a row
// answers it. Pure data operations: who shows the result, and what else a
// settled send releases (a held prompt, a composer draft), stays with the client.
import { confirmedReceiptIds } from './receipt-identities.js'
import { matchSubmissionQueue, queueRowIdentity, type LocalQueueItem, type QueueEntry } from './submission-match.js'
import { delivered } from './submission-lifecycle.js'
import { matchReceiptsToTranscript, needsTextMatch } from './submission-queue.js'
import type { SubmissionUpdate } from './submission-wire.js'

/** A receipt as a view holds it: the store position it appeared at, the row
 *  that confirmed it, and what the composer held when it was sent. */
export interface HeldReceipt extends SubmissionUpdate {
  afterOrd?: number
  matchedRow?: string
  draft?: unknown
}

/** A settled receipt: committed, claiming its row, its draft gone. */
export function settledReceipt<T extends HeldReceipt>(item: T, matchedRow?: string): T {
  const { draft: _draft, ...rest } = item.state === 'uncertain' ? delivered(item) : item
  return (matchedRow ? { ...rest, committed: true, matchedRow } : { ...rest, committed: true }) as T
}

/** Whether the transcript already holds the row with this UUID (newest first:
 *  history can arrive before the receipt's UUID does). */
export function transcriptHasUuid(entries: readonly QueueEntry[], uuid: string): boolean {
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i]!.uuid === uuid) return true
  return false
}

/** The receipts of `list` the transcript settles now: first by the stored
 *  UUIDs of `arrived` (rows that just came in), then by text in `entries` for
 *  those only the transcript can settle. A row answers one send only. `list` comes back unchanged (the same array) when
 *  nothing settles; `settled` holds the receipts as they were before. */
export function settleFromTranscript<T extends HeldReceipt>(
  list: readonly T[],
  entries: readonly QueueEntry[],
  arrived?: readonly QueueEntry[],
): { list: readonly T[]; settled: T[] } {
  const settled: T[] = []
  let next = list
  const ids = arrived ? confirmedReceiptIds(arrived, list) : undefined
  if (ids?.size && list.some((item) => ids.has(item.id))) {
    next = list.map((item) => {
      if (!ids.has(item.id)) return item
      settled.push(item)
      return settledReceipt(item)
    })
  }
  if (entries.length === 0 || !next.some((item) => needsTextMatch(item, 'view'))) return { list: next, settled }
  const consumed = new Set<string>()
  for (const item of next) {
    if (item.uuid) consumed.add(`uuid:${item.uuid}`)
    if (item.matchedRow) consumed.add(item.matchedRow)
  }
  // A message that was turned away is not settled here: its host gives it back.
  const matches = matchReceiptsToTranscript(next, entries, consumed, 'view').filter((match) => !match.ended)
  if (matches.length === 0) return { list: next, settled }
  const rowById = new Map(matches.map(({ id, entry }) => [id, queueRowIdentity(entry)]))
  return {
    list: next.map((item) => {
      if (!rowById.has(item.id)) return item
      settled.push(item)
      return settledReceipt(item, rowById.get(item.id))
    }),
    settled,
  }
}

/** Rows that already answered a local queue item, per chat, by identity with
 *  their `_ord` (untagged rows: +Infinity). A row can only answer an item queued
 *  before it (row._ord > item.afterOrd), so once no pending item is older than a
 *  row, the row is forgotten: the index holds what can still match, not every
 *  delivery. Items the host decides on (`hostOwned`) are never matched here. */
export class QueueRowClaims {
  private readonly rows = new Map<string, Map<string, number>>()

  /** Rows remembered as consumed for a chat (diagnostics and tests). */
  count(chat: string): number {
    return this.rows.get(chat)?.size ?? 0
  }

  forget(chat: string): void {
    this.rows.delete(chat)
  }

  /** Forget the rows no item still pending in `pending` can be answered by. */
  prune(chat: string, pending: readonly LocalQueueItem[]): void {
    const used = this.rows.get(chat)
    if (!used) return
    let oldest = Number.POSITIVE_INFINITY
    for (const item of pending) if (!item.hostOwned) oldest = Math.min(oldest, item.afterOrd)
    for (const [key, ord] of used) if (ord <= oldest && Number.isFinite(ord)) used.delete(key)
    if (used.size === 0) this.rows.delete(chat)
  }

  /** The items of `list` the transcript does not answer yet, or undefined when
   *  it answers none. Answering rows are claimed; stable UUIDs and `_ord` keep
   *  one row from accepting two identical prompts across separate batches. */
  settle(chat: string, list: readonly LocalQueueItem[], entries: readonly QueueEntry[]): LocalQueueItem[] | undefined {
    const used = this.rows.get(chat) ?? new Map<string, number>()
    const matches = matchSubmissionQueue(list.filter((item) => !item.hostOwned), entries, used)
    if (!matches.length) return undefined
    this.rows.set(chat, used)
    const accepted = new Set<string>()
    for (const { item, entry } of matches) {
      const key = queueRowIdentity(entry)
      if (key) used.set(key, typeof entry._ord === 'number' ? entry._ord : Number.POSITIVE_INFINITY)
      accepted.add(item.id)
    }
    const remaining = list.filter((item) => !accepted.has(item.id))
    this.prune(chat, remaining)
    return remaining
  }
}