import { withoutBridgeContext } from './bridge-context.js'
import type { EndedPrompt } from './prompt-ending.js'
import { matchSubmissionQueue, type LocalQueueItem, type QueueEntry } from './submission-match.js'
export {
  matchSubmissionQueue,
  queueRowIdentity,
  queueWatermark,
  type LocalQueueItem,
  type QueueEntry,
} from './submission-match.js'

import type { SubmissionUpdate } from './submission-wire.js'
export type { SubmissionContext, SubmissionUpdate } from './submission-wire.js'

// A late receipt must not bring the queue back after Escape or an accepted journal entry.
export function retainDeliveryProgress(previous: SubmissionUpdate | undefined, receipt: SubmissionUpdate): void {
  if (previous?.requireSubmissionId) receipt.requireSubmissionId = true
  if (previous?.committed) receipt.committed = true
  receipt.fallbackQueue = mergeFallbackQueue(previous?.fallbackQueue, receipt.fallbackQueue)
}

function mergeFallbackQueue(
  previous: SubmissionUpdate['fallbackQueue'],
  update: SubmissionUpdate['fallbackQueue'],
): SubmissionUpdate['fallbackQueue'] {
  if (!previous) return update
  return {
    ...previous,
    ...update,
    ...(previous.consumed ? { consumed: true } : {}),
    ...(previous.dismissed ? { dismissed: true } : {}),
  }
}

// Reconcile lost receipts after a CLI restart or a dropped connection.

const SERVER_OWNED = new Set<SubmissionUpdate['state']>(['queued', 'sending', 'native'])

/** Characters of a message a status frame to a view carries at most. */
export const RECEIPT_PREVIEW_CHARS = 4096

/** A receipt as a view gets it: the message id and states, never the text the
 *  sender already holds (a hosted view takes at most 1 MiB in one post, and a
 *  status change must not cost the size of the message), only a preview for a
 *  view that never had it. Hosts keep the full receipt for themselves. */
export function receiptForView(update: SubmissionUpdate & { restore?: unknown }): SubmissionUpdate {
  if (typeof update.text !== 'string' && update.restore === undefined) return update
  const { text, restore: _restore, ...rest } = update
  if (typeof text !== 'string') return rest
  const shown = withoutBridgeContext(text)
  return shown.length > RECEIPT_PREVIEW_CHARS
    ? { ...rest, preview: shown.slice(0, RECEIPT_PREVIEW_CHARS), truncated: true }
    : { ...rest, preview: shown }
}

/** The frame a view gets for a host event: receipts lose their text. */
export function eventForView(channel: string, args: readonly unknown[]): unknown[] {
  if (channel !== 'session:submission' || !args[1] || typeof args[1] !== 'object') return args as unknown[]
  return [args[0], receiptForView(args[1] as SubmissionUpdate), ...args.slice(2)]
}

export const LOST_RECEIPT_WARNING =
  'Bridge server no longer tracks this message after a restart. Check the transcript before resending.'

/** Unconfirmed without a stored UUID: only the transcript can still settle it.
 *  Receipts the server still tracks wait for their read UUID instead. */
export function unresolvedReceipt(receipt: SubmissionUpdate): boolean {
  return !receipt.committed && !receipt.uuid && receipt.state === 'uncertain' && !!receipt.text
}

/** After a reattach snapshot: the server forgot this pending receipt. */
export function lostAfterSnapshot(receipt: SubmissionUpdate, known: ReadonlySet<string>): boolean {
  return !receipt.committed && !receipt.uuid && SERVER_OWNED.has(receipt.state) && !known.has(receipt.id)
}

export function needsTextMatch(receipt: SubmissionUpdate, owner: 'host' | 'view'): boolean {
  if (receipt.committed || receipt.uuid || receipt.fallbackQueue?.consumed) return false
  if (owner === 'view' && (receipt.fallbackQueue || receipt.truncated)) return false
  return (receipt.state === 'fallback' && !!receipt.fallbackQueue) || unresolvedReceipt(receipt)
}

/** A single row can acknowledge only one send, including after a reconnect.
 * A view can settle legacy receipts locally. Only the host knows which rows
 * were already claimed before a page opened and has the full prompt text. */
export function matchReceiptsToTranscript(
  receipts: ReadonlyArray<SubmissionUpdate & { afterOrd?: number }>,
  entries: readonly QueueEntry[],
  consumed: ReadonlySet<string>,
  owner: 'host' | 'view',
): Array<{ id: string; entry: QueueEntry; ended?: EndedPrompt }> {
  const items: LocalQueueItem[] = []
  for (const receipt of receipts) {
    const queue = receipt.fallbackQueue
    if (!needsTextMatch(receipt, owner)) continue
    if (queue && receipt.state === 'fallback') {
      items.push({
        id: receipt.id,
        engine: receipt.engine,
        content: receipt.text ?? '',
        afterOrd: queue.afterOrd,
        enqueuedAt: queue.enqueuedAt,
      })
    } else {
      items.push({
        id: receipt.id,
        engine: receipt.engine,
        content: receipt.text!,
        enqueuedAt: 0,
        ...(receipt.requireSubmissionId ? { requireSubmissionId: true } : {}),
        afterOrd: queue?.afterOrd ?? receipt.afterOrd ?? -1,
        ...(receipt.createdAt !== undefined ? { notBefore: receipt.createdAt } : { requireOrdinal: true }),
      })
    }
  }
  return matchSubmissionQueue(items, entries, consumed).map(({ item, ...match }) => ({ id: item.id, ...match }))
}
