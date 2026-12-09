// Receipts correlate optimistic user rows by ID and stored UUID. A receipt the
// server can no longer settle (restart, lost read receipt) falls back to the shared
// transcript matcher, bounded by a position watermark and the server's time.
import { signal } from '@preact/signals'
import { tabPromptReady } from './connection'
import { tabActivity } from './ui'
import { tabs } from './tabs'
import type { AgentEngine, SubmissionUpdate } from '../../shared/types'
import {
  LOST_RECEIPT_WARNING,
  lostAfterSnapshot,
  matchReceiptsToTranscript,
  mergeFallbackQueue,
  queueRowIdentity,
  queueWatermark,
  unresolvedReceipt,
} from '../../shared/submission-queue'
import type { JsonlEntryData } from '../types/jsonl'
import { enqueueLocal, reconcileQueueWithEntries, removeLocalQueueItem } from './queue'
import { jsonlEntriesByTab } from './jsonl'
import { withoutBridgeContext } from '../utils/bridge-context'
import { returnToDraft } from '../lib/draft-owner'
import type { WorkspaceDraft } from '../../shared/workspace-draft'
import { noteKept } from './kept-refusals'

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
export interface Submission extends SubmissionUpdate {
  engine?: AgentEngine
  text: string
  timestamp: string
  /** Store position watermark when this id first appeared: older rows never confirm it. */
  afterOrd?: number
  /** Identity of the transcript row that confirmed it (claims the row). */
  matchedRow?: string
  /** Only an optimistic send from this view can return text to its composer. */
  originatedHere?: boolean
  /** What the composer held when this view sent it; returned if refused. */
  draft?: WorkspaceDraft
}
export const modCapabilities = signal(new Map<string, boolean>())
export const submissions = signal(new Map<string, Submission[]>())

// Display keeps the last DISPLAY receipts per tab. IDs that leave it already
// final are remembered apart, well beyond the server's own replay window
// (256 receipts per session), so a late or replayed receipt cannot revive them.
const DISPLAY = 256
const SETTLED = 4096
const settledIds = new Map<string, Set<string>>()
const isFinal = (item: Submission): boolean =>
  !!item.committed || !!item.rejected || item.state === 'read' || item.state === 'cancelled'
function settle(tabId: string, evicted: Submission[]): void {
  let ids = settledIds.get(tabId)
  for (const item of evicted) {
    if (!isFinal(item)) continue
    if (!ids) settledIds.set(tabId, (ids = new Set()))
    ids.add(item.id)
    if (ids.size > SETTLED) ids.delete(ids.values().next().value!)
  }
}

// Retain the free prompt that this view temporarily hid for optimistic sends.
// A local answer can restore it only if no CLI activity or pending send intervened.
const optimisticPrompts = new Map<string, { tabId: string; ready: boolean; activity: unknown }>()

/** Puts a live refusal's draft back; `own` is the draft when this view sent it. */
export type RefusalRestorer = (tabId: string, id: string, own: WorkspaceDraft | undefined) => void
let restorer: RefusalRestorer | undefined
export function setRefusalRestorer(next: RefusalRestorer | undefined): void {
  restorer = next
}

export function receiveSubmission(tabId: string, data: SubmissionUpdate): void {
  updateSubmission(tabId, data)
}

function updateSubmission(
  tabId: string,
  data: SubmissionUpdate,
  originatedHere = false,
  draft?: WorkspaceDraft,
): void {
  if (typeof data.capable === 'boolean') {
    modCapabilities.value = new Map(modCapabilities.value).set(tabId, data.capable)
    return
  }
  if (Array.isArray(data.known)) {
    applyKnownSnapshot(tabId, new Set(data.known))
    return
  }
  if (!data.id) return
  // The receipt echoes what reached the engine, hidden history included.
  if (typeof data.text === 'string') data = { ...data, text: withoutBridgeContext(data.text) }
  const current = submissions.value.get(tabId) ?? []
  const existing = current.find((item) => item.id === data.id)
  // A host sends a view no text (receiptForView): the sender keeps its own; a
  // view that never had the message shows the preview.
  if (typeof data.preview === 'string') {
    // A truncated preview marks the row: its edit asks the host for the whole.
    const { preview, truncated, ...rest } = data
    data = existing?.text || typeof rest.text === 'string' ? rest : { ...rest, text: preview, ...(truncated ? { truncated } : {}) }
  }
  if (!existing && settledIds.get(tabId)?.has(data.id)) return
  if (data.actionRejected) {
    if (existing)
      submissions.value = new Map(submissions.value).set(
        tabId,
        current.map((item) =>
          item.id === data.id ? { ...item, warning: data.warning, dialogEpoch: data.dialogEpoch } : item,
        ),
      )
    return
  }
  // The input could not take this refusal back: the host keeps it, the
  // composer offers it (KeptRefusalNotice). Nothing else changes.
  if (data.kept) {
    noteKept(tabId, { id: data.id, bytes: data.kept.bytes, warning: data.warning ?? '' })
    return
  }
  // A final refusal cannot be undone by an older queued receipt arriving late.
  if (existing?.rejected || existing?.state === 'cancelled') return

  if (data.rejected) {
    // Duplicate IPC must neither duplicate the draft nor revive a cancelled send.
    // The draft the composer sent comes back, not the wire text (which carries
    // editor context and attachment paths).
    const own = existing?.originatedHere
      ? (existing.draft ?? { text: data.text ?? existing.text ?? '', attachments: [] })
      : undefined
    if (restorer) {
      if (!data.snapshot) restorer(tabId, data.id, own)
    } else if (isLiveDeliveryOutcome(data, existing) && (existing?.draft || !existing?.truncated))
      // A truncated preview is never put back in place of the whole.
      returnToDraft(
        tabId,
        `submission:${data.id}:restore`,
        existing?.draft ?? { text: data.text ?? existing?.text ?? '', attachments: [] },
      )
    removeLocalQueueItem(tabId, data.id)
  }
  // The engine declined a command it was handed ("Nothing to compact yet"):
  // the queue no longer waits for it.
  if (data.state === 'cancelled') removeLocalQueueItem(tabId, data.id)
  const item: Submission = {
    text: '',
    engine: tabs.peek().find(tab => tab.id === tabId)?.engine,
    timestamp: new Date(data.createdAt ?? Date.now()).toISOString(),
    ...existing,
    ...data,
    warning: data.warning,
    dialogEpoch: data.dialogEpoch,
    afterOrd: existing?.afterOrd ?? queueWatermark(jsonlEntriesByTab.peek().get(tabId) ?? []),
  }
  item.originatedHere = existing?.originatedHere || originatedHere
  if (draft) item.draft = { text: draft.text, attachments: draft.attachments.map((a) => ({ ...a })) }
  if (existing?.committed) item.committed = true
  // An engine without a CLI mod (codex) reports 'read' without the stored UUID;
  // its transcript row is the message itself, so the receipt adds no row.
  if (item.state === 'read' && !item.uuid && modCapabilities.peek().get(tabId) !== true) item.committed = true
  item.fallbackQueue = mergeFallbackQueue(existing?.fallbackQueue, data.fallbackQueue)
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
  if (
    item.uuid &&
    jsonlEntriesByTab
      .peek()
      .get(tabId)
      ?.some((row) => row.uuid === item.uuid)
  )
    item.committed = true
  // The outcome is known: nothing can be returned to the composer any more.
  if (isFinal(item)) delete item.draft
  const next = existing ? current.map((old) => (old.id === item.id ? item : old)) : [...current, item]
  // Receipt retention is bounded independently of the transcript window.
  const retained = new Set(next.slice(-DISPLAY).map((item) => item.id))
  const keep = (item: Submission): boolean =>
    retained.has(item.id) || (!!item.originatedHere && !item.committed && !item.rejected && item.state !== 'cancelled')
  settle(tabId, next.filter((item) => !keep(item)))
  submissions.value = new Map(submissions.value).set(tabId, settleFromTranscript(tabId, next.filter(keep)))
  const prompt = optimisticPrompts.get(item.id)
  if (item.state === 'read' || item.state === 'cancelled' || item.state === 'fallback' || item.state === 'uncertain') {
    optimisticPrompts.delete(item.id)
    if (
      item.localResponse !== undefined &&
      item.state === 'read' &&
      prompt?.ready &&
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

/** A delivery toast is for the view that sent the message, once per warning:
 *  a refusal, a terminal fallback, an engine declining the message, or a
 *  session that cannot confirm. A receipt this view never held (replayed after
 *  a reload, or sent from another view) or one repeating the warning already
 *  shown stays on its badge. */
export function shouldToastDelivery(data: SubmissionUpdate, shown: Submission | undefined): boolean {
  return !!data.warning && isLiveDeliveryOutcome(data, shown)
}

/** A handling notice is shown once, in the view that sent the message; a
 *  replayed receipt or another view keeps it silent. */
export function shouldToastNotice(data: SubmissionUpdate, shown: Submission | undefined): boolean {
  return !!data.notice && !data.snapshot && !!shown?.originatedHere && shown.notice !== data.notice
}

function isLiveDeliveryOutcome(data: SubmissionUpdate, shown: Submission | undefined): boolean {
  if (data.snapshot) return false
  // Action refusals are unicast to the view that performed the action, which
  // may differ from the view that originally submitted this receipt.
  if (data.actionRejected) return shown?.warning !== data.warning
  if (!(
    data.actionRejected ||
    data.rejected ||
    data.state === 'fallback' ||
    data.state === 'cancelled' ||
    data.capable === false
  ))
    return false

  if (!data.id) return true
  if (!shown?.originatedHere) return false
  if (data.rejected || data.state === 'cancelled') return !shown.rejected && shown.state !== 'cancelled'
  return shown.warning !== data.warning
}

export function optimisticSubmission(tabId: string, text: string, draft?: WorkspaceDraft): string {
  const id = crypto.randomUUID()
  const activity = tabActivity.value.get(tabId)
  const inherited = [...optimisticPrompts.values()].some(
    (prompt) => prompt.tabId === tabId && prompt.ready && prompt.activity === activity,
  )
  optimisticPrompts.set(id, {
    tabId,
    activity,
    ready: tabPromptReady.value.get(tabId) === true || inherited,
  })
  if (optimisticPrompts.size > 256) optimisticPrompts.delete(optimisticPrompts.keys().next().value!)
  updateSubmission(tabId, { id, text, state: 'queued', cancelable: true }, true, draft)
  return id
}

export function pendingSubmissionRows(entries: JsonlEntryData[], items: Submission[]): JsonlEntryData[] {
  const uuids = new Set(entries.map((entry) => entry.uuid))
  return items
    .filter(
      (item) =>
        item.localResponse !== undefined ||
        (item.state !== 'cancelled' &&
          item.state !== 'fallback' &&
          !item.committed &&
          (!item.uuid || !uuids.has(item.uuid))),
    )
    .flatMap<JsonlEntryData>((item) => {
      const user: JsonlEntryData = {
        type: 'user',
        uuid: item.uuid ?? item.id,
        timestamp: item.timestamp,
        message: { role: 'user', content: item.text },
        submissionId: item.id,
        localCommand: item.localResponse !== undefined,
        ...(item.state === 'uncertain' ? { unconfirmedSubmission: true } : {}),
      }
      return item.localResponse === undefined
        ? [user]
        : [
            user,
            {
              type: 'assistant',
              engine: item.engine,
              uuid: `${item.id}:local`,
              timestamp: item.timestamp,
              localCommand: true,
              localResponseKind: item.localResponseKind,
              localResponseTitle: item.localResponseTitle,
              navigation: item.navigation,
              message: { role: 'assistant', content: item.localResponse },
            },
          ]
    })
}

/** Insert local CLI replies and unconfirmed sends in time order without
 *  reordering stored CLI rows. A message still waiting to be delivered stays
 *  last: it has not reached the CLI, so nothing stored can follow it yet. */
export function mergeSubmissionRows(committed: JsonlEntryData[], pending: JsonlEntryData[]): JsonlEntryData[] {
  const timed = (row: JsonlEntryData) => row.localCommand || row.unconfirmedSubmission
  const local = pending
    .filter(timed)
    .sort((a, b) => (a.timestamp ?? '').localeCompare(b.timestamp ?? ''))
  const merged: JsonlEntryData[] = []
  let index = 0
  for (const row of committed) {
    while (index < local.length && (local[index]!.timestamp ?? '') <= (row.timestamp ?? ''))
      merged.push(local[index++]!)
    merged.push(row)
  }
  return [...merged, ...local.slice(index), ...pending.filter((row) => !timed(row))]
}

export function noteSubmissionRows(tabId: string, entries: JsonlEntryData[]): void {
  const current = submissions.peek().get(tabId)
  if (!current) return
  const uuids = new Set(entries.map((row) => row.uuid))
  const byUuid = current.some((item) => !item.committed && item.uuid && uuids.has(item.uuid))
    ? current.map((item) => (item.uuid && uuids.has(item.uuid) ? { ...item, committed: true } : item))
    : current
  const next = settleFromTranscript(tabId, byUuid)
  if (next !== current) submissions.value = new Map(submissions.peek()).set(tabId, next)
}

/** Commit receipts the transcript already answers (see submission-queue.ts). */
function settleFromTranscript(tabId: string, list: Submission[]): Submission[] {
  if (!list.some(unresolvedReceipt)) return list
  const entries = jsonlEntriesByTab.peek().get(tabId) ?? []
  if (entries.length === 0) return list
  const consumed = new Set<string>()
  for (const item of list) {
    if (item.uuid) consumed.add(`uuid:${item.uuid}`)
    if (item.matchedRow) consumed.add(item.matchedRow)
  }
  const matches = matchReceiptsToTranscript(
    list.map((item) => ({ ...item, afterOrd: item.afterOrd ?? -1 })),
    entries,
    consumed,
  )
  if (matches.length === 0) return list
  const rowById = new Map(matches.map(({ id, entry }) => [id, queueRowIdentity(entry)]))
  return list.map((item) =>
    rowById.has(item.id) ? { ...item, committed: true, matchedRow: rowById.get(item.id) } : item,
  )
}

/** Reattach snapshot: pending receipts the server no longer tracks will never
 *  get another update. Show them as unconfirmed (with Dismiss) instead of a
 *  Queued bubble whose Cancel reaches nothing, then let the transcript settle them. */
function applyKnownSnapshot(tabId: string, known: ReadonlySet<string>): void {
  const current = submissions.peek().get(tabId)
  if (!current?.some((item) => lostAfterSnapshot(item, known))) return
  const next = current.map((item) =>
    lostAfterSnapshot(item, known)
      ? {
          ...item,
          state: 'uncertain' as const,
          cancelable: false,
          warning: LOST_RECEIPT_WARNING,
        }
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
