import { endSubmission, LOST_RECEIPT_WARNING, lostAfterSnapshot, reconcileReturn, type QueueEntry } from '@kamin/bridge-submissions'
import type { SubmissionJournal } from './submission-journal.js'
import type { DraftRef } from './submission-window.js'
import type { TranscriptReceipts } from './transcript-receipts.js'

export const NEVER_SENT_WARNING = 'Not sent: the workspace stopped before this message reached the agent, ' +
  'and neither the server nor the chat has it.'

function track(tabs: Map<string, Set<string>>, tabId: string, id: string): void {
  const ids = tabs.get(tabId)
  if (ids) ids.add(id)
  else tabs.set(tabId, new Set([id]))
}

/** Submissions a restart left without an answer. */
export class RestoredSubmissions {
  /** Restored receipts not yet checked against the transcript on disk. */
  private awaitingDisk = new Map<string, Set<string>>()
  /** Restored messages awaiting confirmation (settleUnconfirmed). */
  private unsettled = new Map<string, Set<string>>()
  /** The ids the server listed at its last attach, per tab. */
  private serverKnown = new Map<string, ReadonlySet<string>>()
  /** Earliest entry on disk. Older messages cannot be ruled out. */
  private diskFrom = new Map<string, number>()

  // The broadcast re-enters the ledger synchronously. If it needs to write a
  // draft first, keep the original receipt recoverable until that succeeds.
  private readonly returning = new WeakMap<object, Promise<void>>()

  defer(update: object, job: Promise<void>) {
    this.returning.set(update, job)
    void job.catch(error => console.warn('[bridge] Could not return message', error))
    return false as const
  }

  publishReturn(tabId: string, update: object, finish: () => void) {
    this.journal.publish('session:submission', tabId, update)
    const pending = this.returning.get(update)
    if (pending) void pending.then(finish, () => {})
    else finish()
  }

  constructor(private journal: SubmissionJournal, private receipts: TranscriptReceipts) {}

  /** Restore the duplicate barrier first. Await the transcript before showing uncertain receipts. */
  load(tabIds: Set<string>, options?: { awaitDisk?: boolean }): Array<{ tabId: string; draft: DraftRef }> {
    const state = this.journal.load()
    for (const [tabId, rows] of state?.consumedRows ?? []) if (tabIds.has(tabId)) this.journal.rows.set(tabId, new Set(rows))
    if (state?.submissions.length) for (const id of tabIds) this.journal.returns.track(id)
    const sent: Array<{ tabId: string; draft: DraftRef }> = []
    for (const item of state?.submissions ?? []) {
      if (!tabIds.has(item.tabId)) continue
      if (item.draft) sent.push({ tabId: item.tabId, draft: item.draft })
      const receipt = { ...item.receipt, cancelable: false }
      reconcileReturn(receipt, this.journal.returns.get(item.tabId)?.lookup(receipt.id))
      receipt.createdAt ??= receipt.fallbackQueue?.enqueuedAt
      const uncertain = !receipt.committed && receipt.state !== 'cancelled' && !receipt.fallbackQueue?.consumed
      if (uncertain) Object.assign(receipt, endSubmission(receipt, { end: 'unconfirmed',
        warning: 'Workspace host restarted; delivery is uncertain. This message will not be sent again automatically.' }))
      this.journal.submissions.add(item.tabId, receipt.id, receipt, item.digest, item.bytes, item.draft, item.source)
      if (uncertain && !receipt.fallbackQueue?.dismissed) track(this.unsettled, item.tabId, receipt.id)
      if (uncertain && options?.awaitDisk) track(this.awaitingDisk, item.tabId, receipt.id)
    }
    // Finished messages whose receipts were dropped still block a replay.
    this.journal.submissions.restoreDropped((state?.settled ?? []).filter(([tabId]) => tabIds.has(tabId)))
    // After the caller has cleared the returned drafts (a draft still holding a
    // message must be emptied before an unsent one is given back into it).
    if (!options?.awaitDisk) queueMicrotask(() => { for (const tabId of tabIds) this.settleUnconfirmed(tabId) })
    return sent
  }

  /** A restored message without a confirmation is settled by what is known
   *  of it, never by sending it again. Once the transcript on disk is read and
   *  the server has listed what it tracks: the transcript or the server has it
   *  -> it was delivered (its row settles from them); neither has it -> it
   *  never left, so it is refused like any unsent message: the text goes back
   *  into the input, once, and the row goes. Until then it stays unconfirmed. */
  private settleUnconfirmed(tabId: string): void {
    const known = this.serverKnown.get(tabId)
    const ids = this.unsettled.get(tabId)
    if (!known || !ids || this.awaitsDisk(tabId)) return
    this.receipts.byText(tabId, this.receipts.entries(tabId))
    this.unsettled.delete(tabId)
    for (const id of ids) {
      const held = this.journal.submissions.get(tabId, id)
      if (!held || held.receipt.committed || held.receipt.state !== 'uncertain' || known.has(held.id)) continue
      // Sent before the part of the transcript that was read: it stays unconfirmed.
      if ((held.receipt.createdAt ?? 0) < (this.diskFrom.get(tabId) ?? -Infinity)) continue
      this.publishReturn(tabId, endSubmission({ id: held.id, text: held.receipt.text },
        { end: 'returned', warning: NEVER_SENT_WARNING, restore: held.source }), () => {
        if (!held.receipt.kept) this.journal.submissions.retire(held)
        this.journal.save()
      })
    }
  }

  /** Restored messages of this tab wait for the server's list (its chat has
   *  not attached since the restart): the embedder attaches it to settle them. */
  awaitsServer(tabId: string): boolean {
    return !this.serverKnown.has(tabId) && this.unsettled.has(tabId)
  }

  awaitsDisk(tabId: string): boolean {
    return this.awaitingDisk.has(tabId)
  }

  /** Only receipts absent from the local transcript remain uncertain. */
  settle(tabId: string, entries: readonly QueueEntry[]): void {
    const ids = this.awaitingDisk.get(tabId)
    if (!ids) return
    this.awaitingDisk.delete(tabId)
    let earliest = Infinity
    for (const entry of entries) {
      const time = Date.parse(String(entry.timestamp ?? ''))
      if (time < earliest) earliest = time
    }
    if (Number.isFinite(earliest)) this.diskFrom.set(tabId, earliest)
    this.receipts.settle(tabId, entries)
    for (const id of ids) {
      const held = this.journal.submissions.get(tabId, id)
      if (held && !held.receipt.committed) this.journal.changed(held)
    }
    this.journal.persist()
    this.settleUnconfirmed(tabId)
  }

  /** Reattach snapshot: pending receipts the server process does not track
   *  will never be updated again; stop offering Cancel for them. */
  serverTracks(tabId: string, known: ReadonlySet<string>): void {
    const lost = this.journal.receipts(tabId).filter(receipt => lostAfterSnapshot(receipt, known))
    for (const receipt of lost) {
      Object.assign(receipt, endSubmission(receipt, { end: 'unconfirmed', warning: LOST_RECEIPT_WARNING }))
      this.journal.changed(this.journal.submissions.get(tabId, receipt.id)!)
    }
    this.receipts.byText(tabId, this.receipts.entries(tabId))
    this.serverKnown.set(tabId, known)
    this.settleUnconfirmed(tabId)
  }

  /** Not shown yet: the transcript on disk may already have it. */
  hides(tabId: string, id: string): boolean {
    return !!this.awaitingDisk.get(tabId)?.has(id)
  }

  /** A receipt of this message arrived: it no longer waits for the disk. */
  answered(tabId: string, id: string): void {
    const waiting = this.awaitingDisk.get(tabId)
    if (waiting?.delete(id) && waiting.size === 0) this.awaitingDisk.delete(tabId)
  }

  forgetTab(tabId: string): void {
    for (const tabs of this.all()) tabs.delete(tabId)
  }

  clear(): void {
    for (const tabs of this.all()) tabs.clear()
  }

  private all(): Array<Map<string, unknown>> {
    return [this.awaitingDisk, this.unsettled, this.serverKnown, this.diskFrom]
  }
}
