// Receipts correlate optimistic user rows by ID and stored UUID. A receipt the
// server can no longer settle (restart, lost read receipt) falls back to the shared
// transcript matcher, bounded by a position watermark and the server's time. The
// transitions themselves are @kamin/bridge-submissions' (transcript-settle.ts):
// this view keeps its signals and what a settled send releases here.
import { optimisticPrompts, rememberOptimisticPrompt, settle, settledIds } from './submission-memory'
import { receiptForQueue } from './submission-receipt'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import {
  delivered,
  draftAttachmentKinds,
  endSubmission,
  isFinal,
  LOST_RECEIPT_WARNING,
  lostAfterSnapshot,
  retainDeliveryProgress,
  queueWatermark,
  settleFromTranscript as settleReceipts,
  transcriptHasUuid,
} from '@kamin/bridge-submissions'
import { signal } from '@preact/signals'
import { tabPromptReady } from './connection'
import { tabActivity } from './ui'
import { tabs } from './tabs'
import { claimCommandRows, commandStays, type PendingSubmission } from '@kamin/bridge-client/transcript'
import type { AgentEngine, SubmissionUpdate } from '@kamin/bridge-contracts/types'
import type { JsonlEntryData } from '../types/jsonl'
import { enqueueLocal, reconcileQueueWithEntries, removeLocalQueueItem } from './queue'
import { jsonlEntriesByTab } from './jsonl'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
export { setRefusalRestorer, type RefusalRestorer } from './submission-receipt'
// A submission's states and who moves them:
//   draft -> queued        the composer (optimisticSubmission), which keeps the
//                          draft it sent under the id until the outcome is known;
//   queued/sending/native/fallback/uncertain -> ...   server receipts (the
//                          extension's local refusals use the same receipt);
//   -> read/committed/cancelled/rejected   final: never reverts, even after the
//                          row leaves the display window (settledIds);
//   rejected (live, received by any view) -> back in the draft, once: the
//                          host keeps the refused draft until a composer claims
//                          it (lib/refusal-restores); without that restorer only
//                          the view that sent it returns its own draft.
export interface Submission extends PendingSubmission {
  engine?: AgentEngine
  /** What the composer held when this view sent it; returned if refused. */
  draft?: WorkspaceDraft
  /** The host has said nothing about this send yet: a list it passes on may be older. */
  unanswered?: boolean
}
export const modCapabilities = signal(new Map<string, boolean>())
export const submissions = signal(new Map<string, Submission[]>())

// Display keeps the last DISPLAY receipts per tab. IDs that leave it already
// final are remembered apart, well beyond the server's own replay window
// (256 receipts per session), so a late or replayed receipt cannot revive them.
const DISPLAY = 256

export function receiveSubmission(tabId: string, data: SubmissionUpdate): void {
  updateSubmission(tabId, data)
}

function updateSubmission(tabId: string, receipt: SubmissionUpdate, originatedHere = false, draft?: WorkspaceDraft): void {
  if (typeof receipt.capable === 'boolean') {
    modCapabilities.value = new Map(modCapabilities.value).set(tabId, receipt.capable)
    return
  }
  if (Array.isArray(receipt.known)) {
    applyKnownSnapshot(tabId, new Set(receipt.known))
    return
  }
  if (!receipt.id) return
  const current = submissions.value.get(tabId) ?? []
  const existing = current.find((item) => item.id === receipt.id)
  const data = receiptForQueue(tabId, receipt, existing)
  if (!data) return
  if (data.actionRejected) {
    if (existing) {
      const { warning, dialogEpoch, actions = [] } = data
      const updated = current.map(item => item === existing ? { ...item, warning, dialogEpoch, actions } : item)
      submissions.value = new Map(submissions.value).set(tabId, updated)
    }
    return
  }
  const item: Submission = {
    text: '',
    engine: tabs.peek().find((tab) => tab.id === tabId)?.engine,
    timestamp: new Date(data.createdAt ?? Date.now()).toISOString(),
    ...existing,
    ...data,
    actions: data.actions ?? [],
    warning: data.warning,
    dialogEpoch: data.dialogEpoch,
    afterOrd: existing?.afterOrd ?? queueWatermark(jsonlEntriesByTab.peek().get(tabId) ?? []),
  }
  item.originatedHere = existing?.originatedHere || originatedHere
  item.unanswered = originatedHere
  if (
    originatedHere &&
    capabilitiesOf(item.engine)?.reconcileEarlyEcho &&
    !item.text.trimStart().startsWith('/')
  ) {
    item.rowMayLead = true
    if (tabPromptReady.value.get(tabId) && !tabActivity.value.get(tabId)?.isWorking) item.sentWhileReady = true
  }
  if (originatedHere) {
    const kinds = draftAttachmentKinds(item.text, draft)
    if (kinds) item.attachmentKinds = kinds
  }
  if (draft)
    item.draft = {
      text: draft.text,
      attachments: draft.attachments.map((a) => ({ ...a })),
    }
  retainDeliveryProgress(existing, item)
  // Codex acknowledges delivery before the transcript reaches this view.
  // Even the server's stored UUID can precede the corresponding JSONL batch.
  if (
    item.state === 'read' &&
    item.originatedHere &&
    capabilitiesOf(item.engine)?.reconcileEarlyEcho &&
    !item.rejected &&
    item.localResponse === undefined &&
    !item.text.trimStart().startsWith('/')
  ) {
    item.committed = !!existing?.committed
  } else if (item.state === 'read' && !item.uuid && modCapabilities.peek().get(tabId) !== true) item.committed = true
  // History can arrive before the UUID. Resolve it before deciding whether
  // to enqueue a fallback, and stop at the first match from the newest end.
  if (item.uuid && !item.committed && transcriptHasUuid(jsonlEntriesByTab.peek().get(tabId) ?? [], item.uuid))
    Object.assign(item, delivered(item))
  if (
    item.committed ||
    item.rejected ||
    item.state === 'read' ||
    item.state === 'cancelled' ||
    item.state === 'uncertain' ||
    item.fallbackQueue?.consumed ||
    item.fallbackQueue?.dismissed
  ) {
    removeLocalQueueItem(tabId, item.id)
  } else if (item.state === 'fallback' && item.text && existing?.state !== 'fallback') {
    enqueueLocal(tabId, item.text, {
      id: item.id,
      ...item.fallbackQueue,
      hostOwned: !!item.fallbackQueue,
    })
    // Legacy host without metadata uses the desktop matcher. Browser host
    // settles items directly even when the matching row is outside the replay window.
    reconcileQueueWithEntries(tabId)
  }
  if (commandStays(existing, item)) item.stays = true
  // The outcome is known: nothing can be returned to the composer any more.
  if (isFinal(item)) delete item.draft
  const next = existing ? current.map((old) => (old.id === item.id ? item : old)) : [...current, item]
  // Receipt retention is bounded independently of the transcript window.
  const retained = new Set(next.slice(-DISPLAY).map((item) => item.id))
  const keep = (item: Submission): boolean => retained.has(item.id) || (!!item.originatedHere && !isFinal(item))
  settle(
    tabId,
    next.filter((item) => !keep(item)),
  )
  submissions.value = new Map(submissions.value).set(tabId, settleFromTranscript(tabId, next.filter(keep)))
  const prompt = optimisticPrompts.get(item.id)
  if (item.state === 'read' || item.state === 'cancelled' || item.state === 'fallback' || item.state === 'uncertain') {
    optimisticPrompts.delete(item.id)
    if (
      ((item.localResponse !== undefined && item.state === 'read') ||
        (item.rejected && item.state === 'cancelled')) &&
      prompt?.tabId === tabId &&
      prompt.ready &&
      prompt.activity === tabActivity.value.get(tabId) &&
      !tabActivity.value.get(tabId)?.isWorking &&
      !next.some(
        (other) =>
          other.id !== item.id &&
          !other.committed &&
          ['queued', 'sending', 'native', 'uncertain'].includes(other.state ?? ''),
      )
    ) {
      tabPromptReady.value = new Map(tabPromptReady.value).set(tabId, true)
    }
  }
}

export { shouldToastDelivery, shouldToastNotice } from './submission-notices'
export function optimisticSubmission(tabId: string, text: string, draft?: WorkspaceDraft, actions: SubmissionUpdate['actions'] = []): string {
  const id = crypto.randomUUID()
  rememberOptimisticPrompt(id, tabId, tabActivity.value.get(tabId), tabPromptReady.value.get(tabId) === true)
  updateSubmission(tabId, { id, text, state: 'queued', cancelable: true, actions }, true, draft)
  return id
}

export { pendingSubmissionRows, mergeSubmissionRows } from './submission-rows'

/** The transcript settled these sends without a final host update: a fallback
 *  leaves the local queue and the prompt this view held for it is released. */
function settleFromTranscript(tabId: string, list: Submission[], arrived?: JsonlEntryData[]): Submission[] {
  const entries = jsonlEntriesByTab.peek().get(tabId) ?? []
  const { list: next, settled } = settleReceipts(claimCommandRows(list, arrived ?? entries), entries, arrived)
  for (const item of settled) {
    if (item.state === 'fallback') removeLocalQueueItem(tabId, item.id)
    optimisticPrompts.delete(item.id)
  }
  return next as Submission[]
}

export function noteSubmissionRows(tabId: string, entries: JsonlEntryData[]): void {
  const current = submissions.peek().get(tabId)
  if (!current) return
  const next = settleFromTranscript(tabId, current, entries)
  if (next !== current) submissions.value = new Map(submissions.peek()).set(tabId, next)
}

/** Reattach snapshot: pending receipts the server no longer tracks will never
 *  get another update. Show them as unconfirmed (with Dismiss) instead of a
 *  Queued bubble whose Cancel reaches nothing, then let the transcript settle them. */
function applyKnownSnapshot(tabId: string, known: ReadonlySet<string>): void {
  const current = submissions.peek().get(tabId)
  const lost = (item: Submission) => !item.unanswered && lostAfterSnapshot(item, known)
  if (!current?.some(lost)) return
  const next = current.map((item) =>
    lost(item)
      ? endSubmission(item, {
          end: 'unconfirmed',
          warning: LOST_RECEIPT_WARNING,
        })
      : item,
  )
  submissions.value = new Map(submissions.peek()).set(tabId, settleFromTranscript(tabId, next))
}

export function forgetSubmissions(tabId: string): void {
  for (const [id, prompt] of optimisticPrompts) if (prompt.tabId === tabId) optimisticPrompts.delete(id)
  const next = new Map(submissions.peek())
  next.delete(tabId)
  submissions.value = next
  settledIds.delete(tabId)
  const capabilities = new Map(modCapabilities.peek())
  capabilities.delete(tabId)
  modCapabilities.value = capabilities
}

/** The tab now runs another engine: only that engine's session says whether it
 *  confirms submissions (a Claude CLI mod does, codex does not). */
export function forgetModCapability(tabId: string): void {
  if (!modCapabilities.peek().has(tabId)) return
  const capabilities = new Map(modCapabilities.peek())
  capabilities.delete(tabId)
  modCapabilities.value = capabilities
}
