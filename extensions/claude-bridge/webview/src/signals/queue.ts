import { signal, computed } from '@preact/signals'
import { activeTabId } from './tabs'
import { jsonlEntriesByTab } from './jsonl-store'
import { matchSubmissionQueue, queueRowIdentity, queueWatermark, type LocalQueueItem } from '../../../server/packages/submission-contract/index'

// Claude CLI writes queue-operation entries in JSONL but *without* `content`
// in recent versions (2.1.116+). We can't reconstruct the queue text from
// that stream, so we track it locally: push on send while CLI is busy,
// pop when a matching `user` entry appears in JSONL (CLI accepted the
// message). The queue-operation stream is only a fallback for counts.

export type { LocalQueueItem } from '../../../server/packages/submission-contract/index'
// Rows that already answered an item, by identity, with their `_ord` (untagged
// rows: +Infinity). A row can only answer an item queued before it
// (row._ord > item.afterOrd), so once no pending item is older than a row, the
// row is forgotten: the set holds what can still match, not every delivery.
const consumedRows = new Map<string, Map<string, number>>()

/** Rows remembered as consumed for a tab (diagnostics and tests). */
export function consumedRowCount(tabId: string): number {
  return consumedRows.get(tabId)?.size ?? 0
}

function pruneConsumed(tabId: string, pending: readonly LocalQueueItem[]): void {
  const used = consumedRows.get(tabId)
  if (!used) return
  let oldest = Number.POSITIVE_INFINITY
  for (const item of pending) if (!item.hostOwned) oldest = Math.min(oldest, item.afterOrd)
  for (const [key, ord] of used) if (ord <= oldest && Number.isFinite(ord)) used.delete(key)
  if (used.size === 0) consumedRows.delete(tabId)
}
export const localQueue = signal<Map<string, LocalQueueItem[]>>(new Map())

export function enqueueLocal(tabId: string, content: string, identity?: Partial<LocalQueueItem>): void {
  const next = new Map(localQueue.value)
  const list = [...(next.get(tabId) ?? [])]
  const id = identity?.id ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  if (list.some(item => item.id === id)) return
  list.push({ id, content, enqueuedAt: identity?.enqueuedAt ?? Date.now(),
    afterOrd: identity?.afterOrd ?? queueWatermark(jsonlEntriesByTab.peek().get(tabId) ?? []),
    ...(identity?.hostOwned ? { hostOwned: true } : {}) })
  next.set(tabId, list)
  localQueue.value = next
}

export function removeLocalQueueItem(tabId: string, id: string): void {
  const list = localQueue.peek().get(tabId)
  if (!list?.some(item => item.id === id)) return
  const next = new Map(localQueue.peek())
  const kept = list.filter(item => item.id !== id)
  if (kept.length) next.set(tabId, kept)
  else next.delete(tabId)
  pruneConsumed(tabId, kept)
  localQueue.value = next
}

export function clearLocalQueue(tabId: string): void {
  consumedRows.delete(tabId)
  if (!localQueue.peek().has(tabId)) return
  const next = new Map(localQueue.peek())
  next.delete(tabId)
  localQueue.value = next
}

/** The chat moved to the other agent: the previous agent's CLI is gone with
 *  whatever it had queued, and the server replays the transcript under new
 *  positions, so the rows that answered these items can no longer be matched
 *  (they stayed "pending" until the 10-minute sweep). Items the host decides
 *  on (browser host) keep following its receipts. */
export function dropQueueOnEngineSwitch(tabId: string): void {
  consumedRows.delete(tabId)
  const list = localQueue.peek().get(tabId)
  if (!list?.some(item => !item.hostOwned)) return
  const kept = list.filter(item => item.hostOwned)
  const next = new Map(localQueue.peek())
  if (kept.length) next.set(tabId, kept)
  else next.delete(tabId)
  localQueue.value = next
}

const scheduled = new Set<string>()

/** Read the final transcript once after a burst of synchronous batches. */
export function scheduleQueueReconciliation(tabId: string): void {
  if (scheduled.has(tabId) || !localQueue.peek().get(tabId)?.some(item => !item.hostOwned)) return
  scheduled.add(tabId)
  queueMicrotask(() => {
    scheduled.delete(tabId)
    reconcileQueueWithEntries(tabId)
  })
}

// Стабильные UUID/_ord не дают одной строке принять два одинаковых prompt
// при отдельных JSONL batches. Matcher также используется headless host.
export function reconcileQueueWithEntries(tabId: string): void {
  const list = localQueue.peek().get(tabId)
  if (!list?.length) return
  const used = consumedRows.get(tabId) ?? new Map<string, number>()
  const matches = matchSubmissionQueue(list.filter(item => !item.hostOwned), jsonlEntriesByTab.peek().get(tabId) ?? [], used)
  if (!matches.length) return
  consumedRows.set(tabId, used)
  const accepted = new Set<string>()
  for (const { item, entry } of matches) {
    const key = queueRowIdentity(entry)
    if (key) used.set(key, typeof entry._ord === 'number' ? entry._ord : Number.POSITIVE_INFINITY)
    accepted.add(item.id)
  }
  // Publish one queue change for the entire replay batch.
  const next = new Map(localQueue.peek())
  const remaining = list.filter(item => !accepted.has(item.id))
  if (remaining.length) next.set(tabId, remaining)
  else next.delete(tabId)
  pruneConsumed(tabId, remaining)
  localQueue.value = next
}

// TTL sweep: anything older than 10 minutes without a matching JSONL entry
// is likely stale (user aborted, CLI crashed, etc.) — drop it.
const QUEUE_TTL_MS = 10 * 60 * 1000
export function sweepStaleQueue(): void {
  const now = Date.now()
  let changed = false
  const next = new Map(localQueue.value)
  for (const [tabId, list] of next) {
    const fresh = list.filter(i => i.hostOwned || now - i.enqueuedAt < QUEUE_TTL_MS)
    if (fresh.length === list.length) continue
    changed = true
    pruneConsumed(tabId, fresh)
    if (fresh.length === 0) next.delete(tabId)
    else next.set(tabId, fresh)
  }
  if (changed) localQueue.value = next
}

export const activeLocalQueue = computed<LocalQueueItem[]>(() => {
  const id = activeTabId.value
  if (!id) return []
  return localQueue.value.get(id) ?? []
})
