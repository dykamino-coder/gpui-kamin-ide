import type { PublishedSubmissionReceipt } from '@kamin/bridge-submissions'
import type { TurnRetry } from '@kamin/bridge-contracts/turn-retry'
// All delivery paths share addressed receipts, including native agentInput.
import type { PtySession } from '../types/pty'
import { renewReceiptWindow } from './receipt-window'
import { dismiss, dismissedIds, isDismissed, tellDismissed, type Dismissal } from './submission-dismissed'
import { sendToClient } from './session-io'
import { parseNavigationDraft, type NavigationDraft } from '@kamin/bridge-submissions/navigation'
import { noteMaintenanceRows } from './maintenance-rows'
import { parseSubmissionContext, type SubmissionContext } from '../types/submission'
import { SubmissionUploads } from './submission-uploads'
import { inputBudget, releasesInput } from './session-input-budget'
import { publishSessionTitle } from './session-title-publication'
import {
  attachmentDisplay,
  recordAttachmentRow,
  recordTerminalAttachments,
  type AttachmentSend,
} from './attachment-rows'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { combinedDraft } from './combined-draft'
import { titleSnippet } from './session-title'
import { AcceptedTurns } from './accepted-turns'
import { receiptPlace, type ReceiptPlace } from './receipt-place'

interface Entry extends AttachmentSend {
  uploads?: SubmissionUploads
  sentAsFile?: boolean
  delivering?: boolean
  recordedUuid?: string
  place?: ReceiptPlace | undefined
  /** A line for the sender about how the message was handled (never part of its text). */
  notice?: string
}

/** Every later receipt of this submission carries the notice; the view that
 *  sent the message shows it once. */
export function setSubmissionNotice(session: PtySession, id: string, notice: string): void {
  const entry = entries(session).get(id)
  if (entry) entry.notice = notice
}
export function setSubmissionSentAsFile(session: PtySession, id: string): void {
  const entry = entries(session).get(id)
  if (entry) entry.sentAsFile = true
}
const receipts = new WeakMap<PtySession, Map<string, Entry>>()
const nativeSubmissionIds = new WeakMap<PtySession, string>()
const queueOwners = new WeakMap<PtySession, (id: string) => boolean>()
const MAX_RECEIPTS = 256
const UNSAID = 'The session ended before delivery was confirmed. Check the conversation before sending again.'
const turns = new AcceptedTurns<PtySession, Entry>(MAX_RECEIPTS)

/** A queue and its outcomes have one retention boundary. Other command
 * traffic must not evict a receipt while that queue still advertises its ID. */
export function retainQueueReceipts(session: PtySession, owns: (id: string) => boolean): void {
  queueOwners.set(session, owns)
}

export function forgetQueueReceipt(session: PtySession, id: string): void {
  if (receipts.get(session)?.delete(id)) renewReceiptWindow(session)
}

function entries(session: PtySession): Map<string, Entry> {
  let items = receipts.get(session)
  if (!items) receipts.set(session, (items = new Map()))
  return items
}

/** First acceptance owns the text and manifest; retries cannot replace them. */
export function registerSubmission(session: PtySession, id: string, text: string, context?: unknown): void {
  const items = entries(session)
  if (items.has(id) || isDismissed(session, id)) return
  if (items.size >= MAX_RECEIPTS) {
    // A dismissed ID remains terminal for this PTY's lifetime, including late
    // callbacks after the ordinary replay window has rolled over.
    const settled = [...items].find(
      ([id, item]) =>
        !queueOwners.get(session)?.(id) &&
        item.receipt &&
        (item.receipt.committed || item.receipt.rejected || ['read', 'cancelled'].includes(String(item.receipt.state))),
    )
    if (settled) forgetQueueReceipt(session, settled[0])
  }
  const original = parseSubmissionContext(context)?.original
  const uploads = original?.attachments.length
    ? new SubmissionUploads(session, submissionNativeId(session), id, original.attachments)
    : undefined
  items.set(id, { text, original, uploads, attachmentDisplay: attachmentDisplay(session, text, original) })
}

export function submissionNativeId(session: PtySession): string | undefined {
  return nativeSubmissionIds.get(session) ?? session.launchConfig?.resumeConversationId ?? undefined
}

function rememberSubmissionAttachments(session: PtySession, entry: Entry): void {
  const identity = () => submissionNativeId(session) ?? (session.conversation ? undefined : session.cliConversationId)
  entry.uploads?.record(identity, entry.receipt)
}
export function submissionUploads(session: PtySession, id: string) {
  return receipts.get(session)?.get(id)?.uploads
}

/** Flush submissions accepted before the CLI declared its native identity. */
export function rememberSubmissionIdentity(session: PtySession, nativeId: string): void {
  if (nativeSubmissionIds.get(session) === nativeId) return
  nativeSubmissionIds.set(session, nativeId)
  for (const entry of receipts.get(session)?.values() ?? []) rememberSubmissionAttachments(session, entry)
}

export function submissionOriginal(session: PtySession, id: string): NavigationDraft | undefined {
  return parseNavigationDraft(receipts.get(session)?.get(id)?.original)
}

export function submissionContext(session: PtySession, id: string): SubmissionContext | undefined {
  const original = submissionOriginal(session, id)
  return original ? { original } : undefined
}

/** Native asynchronous delivery has no queue receipt until acceptance/failure. */
export function beginSubmissionDelivery(session: PtySession, id: string): void {
  const entry = entries(session).get(id)
  if (entry) entry.delivering = true
}

/** Either the read receipt or the transcript write can arrive first. */
export function recordSubmissionRow(session: PtySession, id: string, uuid: string): void {
  const entry = receipts.get(session)?.get(id)
  if (!entry || entry.recordedUuid || entry.receipt?.rejected || entry.receipt?.committed) return
  entry.recordedUuid = uuid
  recordAttachmentRow(session, entry, uuid)
  if (entry.receipt?.state === 'read') publishSubmission(session, entry.receipt)
}

export function noteSubmissionRows(session: PtySession, rows: JsonlEntry[]): void {
  noteMaintenanceRows(session, rows)
  recordTerminalAttachments(session, receipts.get(session), rows)
}

export function publishSubmission(session: PtySession, receipt: PublishedSubmissionReceipt): void {
  const id = receipt.id
  if (typeof id !== 'string' || !id) return
  if (tellDismissed(session, id)) return
  if (receipt.state === 'cancelled' && receipt.committed && !receipt.rejected) {
    closeReceipt(session, id)
    return
  }
  registerSubmission(session, id, String(receipt.text ?? ''))
  // A receipt past `sending` means the message has left Bridge's hands.
  if (releasesInput(receipt)) inputBudget(session).settle(id)
  const entry = entries(session).get(id)!
  if (!receipt.rejected && (receipt.state === 'sending' || receipt.state === 'read')) {
    const title = titleSnippet(entry.original?.text ?? entry.text)
    if (title) publishSessionTitle(session, title, 'prompt')
  }
  if (entry.recordedUuid && receipt.state === 'read' && !receipt.rejected)
    receipt = { ...receipt, uuid: entry.recordedUuid, committed: true }
  if (receipt.uuid && !receipt.rejected) recordAttachmentRow(session, entry, receipt.uuid)
  // A refused message goes back to a composer. The view that sent it may be
  // gone (reloaded, another window), so the refusal itself carries the draft.
  const restore = receipt.rejected ? parseNavigationDraft(entry.original) : undefined
  // Delivered into the running turn: every later receipt of that delivery says so.
  const cutIn = receipt.cutIn || (receipt.state !== 'queued' && !receipt.rejected && entry.receipt?.cutIn)
  turns.observe(session, entry, receipt, !!cutIn)
  entry.place = receiptPlace(session, entry.text, receipt, entry.place)
  entry.receipt = {
    ...receipt,
    ...(cutIn ? { cutIn: true } : {}),
    ...entry.place,
    actions: receipt.actions ?? (receipt.state === 'uncertain' && !receipt.committed ? ['dismiss'] : []),
    text: entry.text,
    ...(entry.sentAsFile ? { sentAsFile: true } : {}),
    ...(restore ? { restore } : {}),
    ...(entry.notice ? { notice: entry.notice } : {}),
  }
  rememberSubmissionAttachments(session, entry)
  sendToClient(session.ws, { ...entry.receipt, type: 'session:submission', sessionId: session.id })
}

export function replaySubmissionReceipt(session: PtySession, id: string): boolean {
  if (tellDismissed(session, id)) return true
  const entry = receipts.get(session)?.get(id)
  const receipt = entry?.receipt
  if (!receipt) return !!entry?.delivering
  sendToClient(session.ws, { ...receipt, type: 'session:submission', sessionId: session.id, snapshot: true })
  return true
}

export function replaySubmissionReceipts(session: PtySession): void {
  for (const id of submissionReceiptIds(session)) replaySubmissionReceipt(session, id)
}

export function submissionReceiptIds(session: PtySession): string[] {
  return [...(receipts.get(session)?.keys() ?? []), ...dismissedIds(session)]
}

/** What became of each message, for a client that left before it was said: a refused one goes back to it, the
 *  others are told as a reattach tells them. One still on its way to the engine has no receipt, and gets none now. */
export function lastOutcomes(session: PtySession): PublishedSubmissionReceipt[] {
  return [...(receipts.get(session) ?? [])].map(([id, { receipt, text }]) =>
    receipt?.rejected
      ? { ...receipt }
      : {
          ...(receipt ?? { id, text, state: 'uncertain', cancelable: false, actions: ['dismiss'], warning: UNSAID }),
          snapshot: true,
        },
  )
}

function closeReceipt(session: PtySession, id: string, how: Dismissal = 'asked'): void {
  receipts.get(session)?.delete(id)
  inputBudget(session).settle(id)
  dismiss(session, id, how)
}

/** The chat goes on with another conversation, empty or older: what the receipts
 *  alone keep of the old one goes with it. What still waits is for the new one. */
export function leaveReceipts(session: PtySession): void {
  for (const [id, { receipt, place }] of [...(receipts.get(session) ?? [])])
    if (place && (receipt?.localResponse !== undefined || (receipt?.committed && receipt.state === 'fallback')))
      closeReceipt(session, id, 'left')
}

/** The message the latest turn answers, with those sent into that turn: what
 *  Retry of a turn cut by a restart sends. Undefined when none is confirmed. */
export function latestTurnMessage(session: PtySession): TurnRetry | undefined {
  const parts = turns.latest(session, receipts.get(session)?.values())
  if (!parts.length) return undefined
  const draft = combinedDraft(parts.map((part) => part.entry))
  if (draft === null) return undefined
  return {
    uuids: parts.map((part) => part.uuid),
    text: parts.map((part) => part.entry.text).join('\n\n'),
    ...(draft ? { draft } : {}),
  }
}

/** Called after a queue's own action, so its internal lifecycle also settles. */
export function dismissSubmissionReceipt(session: PtySession, id: string): boolean {
  if (tellDismissed(session, id)) return true
  const entry = receipts.get(session)?.get(id)
  // A replacement PTY cannot know a receipt restored by only one client.
  // Acknowledge its absence definitively; never leave that Dismiss unanswered.
  if (!entry) {
    closeReceipt(session, id, 'missing')
    return true
  }
  if (entry.receipt?.state !== 'uncertain') return false
  closeReceipt(session, id)
  return true
}
