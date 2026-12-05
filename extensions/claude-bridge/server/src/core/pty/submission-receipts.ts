// All delivery paths share addressed receipts, including native agentInput.
import type { PtySession } from './types'
import { sendToClient } from './session-io'
import { parseNavigationDraft, type NavigationDraft } from '../../shared/navigation'
import { parseSubmissionContext, type SubmissionContext } from '../types/submission'
import { rememberAttachments } from '../conversation/submission-attachments'

interface Entry {
  text: string
  context?: SubmissionContext
  original?: NavigationDraft
  receipt?: Record<string, unknown>
  delivering?: boolean
  /** A line for the sender about how the message was handled (never part of its text). */
  notice?: string
}

/** Every later receipt of this submission carries the notice; the view that
 *  sent the message shows it once. */
export function setSubmissionNotice(session: PtySession, id: string, notice: string): void {
  const entry = entries(session).get(id)
  if (entry) entry.notice = notice
}
const receipts = new WeakMap<PtySession, Map<string, Entry>>()
const nativeSubmissionIds = new WeakMap<PtySession, string>()
const queueOwners = new WeakMap<PtySession, (id: string) => boolean>()
// Terminal tombstones contain IDs only: no draft text, context or attachments.
const dismissed = new WeakMap<PtySession, Set<string>>()
const MAX_RECEIPTS = 256

/** A queue and its outcomes have one retention boundary. Other command
 * traffic must not evict a receipt while that queue still advertises its ID. */
export function retainQueueReceipts(session: PtySession, owns: (id: string) => boolean): void {
  queueOwners.set(session, owns)
}

export function forgetQueueReceipt(session: PtySession, id: string): void {
  receipts.get(session)?.delete(id)
}

function entries(session: PtySession): Map<string, Entry> {
  let items = receipts.get(session)
  if (!items) receipts.set(session, (items = new Map()))
  return items
}

/** First acceptance owns the text and manifest; retries cannot replace them. */
export function registerSubmission(session: PtySession, id: string, text: string, context?: unknown): void {
  const items = entries(session)
  if (items.has(id) || dismissed.get(session)?.has(id)) return
  if (items.size >= MAX_RECEIPTS) {
    // A dismissed ID remains terminal for this PTY's lifetime, including late
    // callbacks after the ordinary replay window has rolled over.
    const settled = [...items].find(
      ([id, item]) =>
        !queueOwners.get(session)?.(id) &&
        item.receipt &&
        (item.receipt.committed || item.receipt.rejected || ['read', 'cancelled'].includes(String(item.receipt.state))),
    )
    if (settled) items.delete(settled[0])
  }
  items.set(id, {
    text,
    context: parseSubmissionContext(context),
    original: parseNavigationDraft((context as { original?: unknown } | undefined)?.original),
  })
  rememberSubmissionAttachments(session, items.get(id)!)
}

function rememberSubmissionAttachments(session: PtySession, entry: Entry): void {
  const nativeId =
    nativeSubmissionIds.get(session) ??
    session.launchConfig?.resumeConversationId ??
    (!session.conversation ? session.cliConversationId : undefined)
  if (entry.context?.attachments.length && nativeId)
    rememberAttachments(session.engine ?? 'claude', nativeId, entry.text, entry.context)
}

/** Flush submissions accepted before the CLI declared its native identity. */
export function rememberSubmissionIdentity(session: PtySession, nativeId: string): void {
  nativeSubmissionIds.set(session, nativeId)
  for (const entry of receipts.get(session)?.values() ?? []) rememberSubmissionAttachments(session, entry)
}

export function submissionOriginal(session: PtySession, id: string): NavigationDraft | undefined {
  return parseNavigationDraft(receipts.get(session)?.get(id)?.original)
}

export function submissionContext(
  session: PtySession,
  id: string,
): (Partial<SubmissionContext> & { original?: NavigationDraft }) | undefined {
  const entry = receipts.get(session)?.get(id)
  if (!entry) return
  return {
    ...parseSubmissionContext(entry.context),
    ...(entry.original ? { original: parseNavigationDraft(entry.original) } : {}),
  }
}

/** Native asynchronous delivery has no queue receipt until acceptance/failure. */
export function beginSubmissionDelivery(session: PtySession, id: string): void {
  const entry = entries(session).get(id)
  if (entry) entry.delivering = true
}

export function publishSubmission(session: PtySession, receipt: Record<string, unknown>): void {
  const id = receipt.id
  if (typeof id !== 'string' || !id) return
  if (dismissed.get(session)?.has(id)) {
    sendDismissed(session, id)
    return
  }
  if (receipt.state === 'cancelled' && receipt.committed && !receipt.rejected) {
    closeReceipt(session, id)
    return
  }
  registerSubmission(session, id, String(receipt.text ?? ''))
  const entry = entries(session).get(id)!
  if (receipt.committed && !receipt.rejected) rememberSubmissionAttachments(session, entry)
  entry.receipt = {
    ...receipt,
    text: entry.text,
    ...(entry.notice ? { notice: entry.notice } : {}),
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
  sendToClient(session.ws, entry.receipt)
}

export function replaySubmissionReceipt(session: PtySession, id: string): boolean {
  if (dismissed.get(session)?.has(id)) {
    sendDismissed(session, id)
    return true
  }
  const entry = receipts.get(session)?.get(id)
  const receipt = entry?.receipt
  if (!receipt) return !!entry?.delivering
  sendToClient(session.ws, { ...receipt, snapshot: true })
  return true
}

export function replaySubmissionReceipts(session: PtySession): void {
  for (const id of submissionReceiptIds(session)) replaySubmissionReceipt(session, id)
}

export function submissionReceiptIds(session: PtySession): string[] {
  return [...(receipts.get(session)?.keys() ?? []), ...(dismissed.get(session) ?? [])]
}

function sendDismissed(session: PtySession, id: string, receiptMissing = false): void {
  sendToClient(session.ws, {
    type: 'session:submission',
    sessionId: session.id,
    id,
    state: 'cancelled',
    committed: true,
    cancelable: false,
    ...(receiptMissing ? { receiptMissing: true } : {}),
  })
}

function closeReceipt(session: PtySession, id: string, receiptMissing = false): void {
  let ids = dismissed.get(session)
  if (!ids) dismissed.set(session, (ids = new Set()))
  ids.add(id)
  receipts.get(session)?.delete(id)
  sendDismissed(session, id, receiptMissing)
}

/** Called after a queue's own action, so its internal lifecycle also settles. */
export function dismissSubmissionReceipt(session: PtySession, id: string): boolean {
  if (dismissed.get(session)?.has(id)) return replaySubmissionReceipt(session, id)
  const entry = receipts.get(session)?.get(id)
  // A replacement PTY cannot know a receipt restored by only one client.
  // Acknowledge its absence definitively; never leave that Dismiss unanswered.
  if (!entry) {
    closeReceipt(session, id, true)
    return true
  }
  if (!entry.receipt) return false
  if (entry.receipt.state !== 'uncertain') return false
  closeReceipt(session, id)
  return true
}
