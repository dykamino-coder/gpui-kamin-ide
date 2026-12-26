// What a page that opens now needs of the messages that are over. Most of them
// it draws nothing of: the transcript shows the message, and the receipt adds no
// caption, answer or action to its row. A host names those only to a page that
// still waits for them.
import { unresolvedReceipt } from './submission-queue.js'
import type { SubmissionUpdate } from './submission-wire.js'

/** Over, with nothing of its own to show. */
export function spentReceipt(receipt: SubmissionUpdate): boolean {
  if (receipt.localResponse !== undefined || receipt.navigation || receipt.kept || receipt.cutIn) return false
  if (receipt.state === 'cancelled') return true
  // A stored row can still carry the caption of any other state.
  const captioned = receipt.state !== 'read' && !!receipt.uuid
  const queue = receipt.state === 'fallback' ? receipt.fallbackQueue : undefined
  return !captioned && (!!receipt.committed || !!queue?.consumed || !!queue?.dismissed)
}

/** Which of a chat's receipts own rows a page may otherwise give to another
 *  message: while a page settles one by its text, rows that arrive after the
 *  receipts (the rest of a replay) may be those of the finished ones. */
export function rowOwnersNeeded(receipts: readonly SubmissionUpdate[]): boolean {
  return receipts.some(unresolvedReceipt)
}