// All delivery paths share addressed receipts, including native agentInput.
import type { PtySession } from './types'
import { sendToClient } from './session-io'
import { parseSubmissionContext, type SubmissionContext } from '../types/submission'

interface Entry {
  text: string
  context?: SubmissionContext
  receipt?: Record<string, unknown>
  dismissed?: boolean
  delivering?: boolean
}
const receipts = new WeakMap<PtySession, Map<string, Entry>>()
const MAX_RECEIPTS = 256

function entries(session: PtySession): Map<string, Entry> {
  let items = receipts.get(session)
  if (!items) receipts.set(session, (items = new Map()))
  return items
}

/** First acceptance owns the text and manifest; retries cannot replace them. */
export function registerSubmission(session: PtySession, id: string, text: string, context?: unknown): void {
  const items = entries(session)
  if (items.has(id)) return
  if (items.size >= MAX_RECEIPTS) {
    // A dismissed ID remains terminal for this PTY's lifetime, including late
    // callbacks after the ordinary replay window has rolled over.
    const settled = [...items].find(
      ([, item]) =>
        !item.dismissed &&
        item.receipt &&
        (item.receipt.committed || item.receipt.rejected || ['read', 'cancelled'].includes(String(item.receipt.state))),
    )
    if (settled) items.delete(settled[0])
  }
  items.set(id, { text, context: parseSubmissionContext(context) })
}

export function submissionContext(session: PtySession, id: string): SubmissionContext | undefined {
  return parseSubmissionContext(receipts.get(session)?.get(id)?.context)
}

/** Native asynchronous delivery has no queue receipt until acceptance/failure. */
export function beginSubmissionDelivery(session: PtySession, id: string): void {
  const entry = entries(session).get(id)
  if (entry) entry.delivering = true
}

export function publishSubmission(session: PtySession, receipt: Record<string, unknown>): void {
  const id = receipt.id
  if (typeof id !== 'string' || !id) return
  registerSubmission(session, id, String(receipt.text ?? ''))
  const entry = entries(session).get(id)!
  // Dismiss closes the receipt, not the native delivery. Late ACKs stay closed.
  if (entry.dismissed) {
    sendToClient(session.ws, entry.receipt!)
    return
  }
  entry.receipt = {
    ...receipt,
    text: entry.text,
    ...(receipt.rejected && entry.context
      ? {
          restore: {
            operationId: `submission:${id}:restore`,
            submissionId: id,
            text: entry.text,
            ...parseSubmissionContext(entry.context),
          },
        }
      : {}),
  }
  if (receipt.state === 'cancelled' && receipt.committed) entry.dismissed = true
  sendToClient(session.ws, entry.receipt)
}

export function replaySubmissionReceipt(session: PtySession, id: string): boolean {
  const entry = receipts.get(session)?.get(id)
  const receipt = entry?.receipt
  if (!receipt) return !!entry?.delivering
  sendToClient(session.ws, receipt)
  return true
}

export function replaySubmissionReceipts(session: PtySession): void {
  for (const id of receipts.get(session)?.keys() ?? []) replaySubmissionReceipt(session, id)
}

export function submissionReceiptIds(session: PtySession): string[] {
  return [...(receipts.get(session)?.keys() ?? [])]
}

/** Called after a queue's own action, so its internal lifecycle also settles. */
export function dismissSubmissionReceipt(session: PtySession, id: string): boolean {
  const entry = receipts.get(session)?.get(id)
  if (!entry?.receipt) return false
  if (entry.dismissed) return replaySubmissionReceipt(session, id)
  if (entry.receipt.state !== 'uncertain') return false
  entry.dismissed = true
  entry.receipt = { ...entry.receipt, state: 'cancelled', committed: true, cancelable: false }
  delete entry.receipt.warning
  delete entry.receipt.dialogEpoch
  sendToClient(session.ws, entry.receipt)
  return true
}
