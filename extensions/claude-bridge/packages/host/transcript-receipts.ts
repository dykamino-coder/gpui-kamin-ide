import { confirmedReceiptIds, delivered, matchReceiptsToTranscript, needsTextMatch, promptRefusal, type QueueEntry, type SubmissionUpdate } from '@kamin/bridge-submissions'
import type { SubmissionJournal } from './submission-journal.js'

function claimedRows(receipts: SubmissionUpdate[], used: ReadonlySet<string>): Set<string> {
  const claimed = new Set(used)
  for (const receipt of receipts) if (receipt.uuid) claimed.add(`uuid:${receipt.uuid}`)
  return claimed
}

/** Settles receipts by the transcript rows that answer them. */
export class TranscriptReceipts {
  /** Chats with a receipt that came while their rows were on the way. */
  private readonly unsearched = new Set<string>()

  constructor(private journal: SubmissionJournal, readonly entries: (tabId: string) => readonly QueueEntry[],
    /** `entries` holds rows of this chat that no page was given yet. */
    private rowsComing: (tabId: string) => boolean = () => false) {}

  /** The chat is gone, or all of them: its rows are claimed by nobody. */
  forget(tabId?: string): void {
    for (const kept of [this.journal.rows, this.unsearched]) if (tabId === undefined) kept.clear(); else kept.delete(tabId)
  }

  observe(channel: string, [tabId, data]: any[]): void {
    if (channel === 'jsonl-entries' && Array.isArray(data)) this.read(tabId, data)
    if (channel === 'jsonl-status' && data?.left) this.leave(tabId)
  }

  /** The chat goes on with another conversation, and what is over stays with the one it was sent in. The
   *  server ends the messages of its own session so; those of an earlier one only this host still has. */
  private leave(tabId: string): void {
    for (const { id, rejected, committed, state, localResponse } of this.journal.receipts(tabId))
      if (!rejected && (committed || state === 'read' || localResponse !== undefined))
        this.journal.publish('session:submission', tabId, { id, state: 'cancelled', committed: true, cancelable: false, actions: [], left: true })
  }

  /** Rows of a chat went to the pages. */
  read(tabId: string, rows: readonly QueueEntry[], withheld = false): void {
    if (this.journal.submissions.needsTranscript(tabId)) this.settle(tabId, rows, withheld)
    if (this.unsearched.has(tabId)) this.arrived(tabId)
  }

  /** A receipt came, and its row may have come before it. A row still on its way
   *  settles it when it goes: a page would drop the message before that. */
  arrived(tabId: string): void {
    this.unsearched.delete(tabId)
    if (!this.journal.submissions.needsTranscript(tabId)) return
    if (this.rowsComing(tabId)) this.unsearched.add(tabId)
    else this.settle(tabId, this.entries(tabId))
  }

  /** `withheld`: no page is sent these rows. A page shows a read message until
   *  its row comes and settles it then; told before that, it would drop it. */
  settle(tabId: string, entries: readonly QueueEntry[], withheld = false): void {
    this.byUuid(tabId, entries, withheld)
    this.byText(tabId, entries)
  }

  private byUuid(tabId: string, entries: readonly QueueEntry[], withheld: boolean): void {
    const { submissions, rows } = this.journal
    if (!submissions.waitingForRows(tabId) || !entries.length) return
    const confirmed = confirmedReceiptIds(entries, this.journal.receipts(tabId), rows.get(tabId))
    if (!confirmed.size) return
    // Publish in submission order. Settling an earlier item can evict a later one.
    for (const held of submissions.of(tabId)) {
      const receipt = held.receipt
      if (!confirmed.has(receipt.id)) continue
      if (submissions.get(tabId, held.id) !== held) continue
      rows.rememberIdentities(tabId, [`uuid:${receipt.uuid}`])
      const quiet = withheld && receipt.state === 'read'
      Object.assign(receipt, delivered(receipt))
      this.journal.changed(held, quiet)
    }
  }

  /** One transcript cursor for lost receipts and terminal sends in submission order.
   *  The record of a message that was turned away gives it back: the server that
   *  would have said so is gone, or lost its connection meanwhile. */
  byText(tabId: string, entries: readonly QueueEntry[]): void {
    if (!entries.length || !this.awaitsText(tabId)) return
    const { submissions, rows } = this.journal
    const receipts = this.journal.receipts(tabId)
    const claimed = claimedRows(receipts, rows.get(tabId) ?? new Set())
    const matches = matchReceiptsToTranscript(receipts, entries, claimed, 'host')
    if (!matches.length) return
    // Settling one receipt may evict a dismissed match. Its row stays claimed.
    rows.remember(tabId, matches)
    let returned = false
    for (const { id, ended } of matches) {
      const held = submissions.get(tabId, id)
      if (!held) continue
      if (ended) {
        this.journal.giveBack(held, promptRefusal(ended))
        returned = true
        continue
      }
      if (held.receipt.state === 'fallback')
        held.receipt.fallbackQueue = { ...held.receipt.fallbackQueue!, consumed: true }
      else Object.assign(held.receipt, delivered(held.receipt))
      this.journal.changed(held)
    }
    if (returned) this.journal.commit()
  }

  private awaitsText(tabId: string): boolean {
    for (const held of this.journal.submissions.waitingForRows(tabId) ?? [])
      if (needsTextMatch(held.receipt, 'host')) return true
    return false
  }
}
