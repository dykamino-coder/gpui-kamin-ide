import { signal, computed } from '@preact/signals'
import { activeTabId } from './tabs'
import { jsonlEntriesByTab } from './jsonl-store'
import { QueueRowClaims, queueWatermark, type LocalQueueItem } from '@kamin/bridge-submissions'

// Claude CLI writes queue-operation entries in JSONL but *without* `content`
// in recent versions (2.1.116+). We can't reconstruct the queue text from
// that stream, so we track it locally: push on send while CLI is busy,
// pop when a matching `user` entry appears in JSONL (CLI accepted the
// message). The queue-operation stream is only a fallback for counts.

export type { LocalQueueItem } from '@kamin/bridge-submissions'
// Rows that already answered an item (QueueRowClaims: bounded by the oldest
// pending item, shared with every client of @kamin/bridge-submissions).
const claims = new QueueRowClaims()

/** Rows remembered as consumed for a tab (diagnostics and tests). */
export function consumedRowCount(tabId: string): number {
  return claims.count(tabId)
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
  claims.prune(tabId, kept)
  localQueue.value = next
}

export function clearLocalQueue(tabId: string): void {
  claims.forget(tabId)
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
  claims.forget(tabId)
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

// The shared matcher (also the headless host's) settles the items; this view
// publishes one queue change for the whole replay batch.
export function reconcileQueueWithEntries(tabId: string): void {
  const list = localQueue.peek().get(tabId)
  if (!list?.length) return
  const remaining = claims.settle(tabId, list, jsonlEntriesByTab.peek().get(tabId) ?? [])
  if (!remaining) return
  const next = new Map(localQueue.peek())
  if (remaining.length) next.set(tabId, remaining)
  else next.delete(tabId)
  localQueue.value = next
}

export const activeLocalQueue = computed<LocalQueueItem[]>(() => {
  const id = activeTabId.value
  if (!id) return []
  return localQueue.value.get(id) ?? []
})
