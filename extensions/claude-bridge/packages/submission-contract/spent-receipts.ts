// What a page that opens now needs of the messages that are over. Most of them
// it draws nothing of: the transcript shows the message, and the receipt adds no
// caption, answer or action to its row. A host names those only to a page that
// still waits for them.
import { unresolvedReceipt } from './submission-queue.js'
import type { SubmissionUpdate } from './submission-wire.js'

/** Over, with nothing of its own to show. A terminal fallback is not among
 *  them: the page keeps its queue by the receipt, whatever a late frame says. */
export function spentReceipt(receipt: SubmissionUpdate): boolean {
  if (receipt.left) return true
  if (receipt.localResponse !== undefined || receipt.navigation || receipt.kept || receipt.cutIn) return false
  if (receipt.state === 'cancelled') return true
  // A stored row can still carry the caption of any other state.
  return !!receipt.committed && (receipt.state === 'read' || (receipt.state !== 'fallback' && !receipt.uuid))
}

/** A frame that says again what is over (a server repeats the receipts of a
 *  session it takes back). A page that was not told of the message would take
 *  it for one still on its way to the transcript. */
export function repeatsSpent(previous: SubmissionUpdate | undefined, update: SubmissionUpdate, merged: SubmissionUpdate): boolean {
  return !!previous && spentReceipt(previous) && spentReceipt(merged) && !update.actionRejected && merged.notice === previous.notice
}

/** Which of a chat's receipts own rows a page may otherwise give to another
 *  message: while a page settles one by its text, rows that arrive after the
 *  receipts (the rest of a replay) may be those of the finished ones. */
export function rowOwnersNeeded(receipts: readonly SubmissionUpdate[]): boolean {
  return receipts.some(unresolvedReceipt)
}