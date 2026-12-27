import { confirmedReceiptIds, matchReceiptsToTranscript, needsTextMatch, promptRefusal, type QueueEntry, type SubmissionUpdate } from '@kamin/bridge-submissions'
import type { SubmissionJournal } from './submission-journal.js'

function claimedRows(receipts: SubmissionUpdate[], used: ReadonlySet<string>): Set<string> {
  const claimed = new Set(used)
  for (const receipt of receipts) if (receipt.uuid) claimed.add(`uuid:${receipt.uuid}`)
  return claimed
}

/** Settles receipts by the transcript rows that answer them. */
export class TranscriptReceipts {
  constructor(private journal: SubmissionJournal, readonly entries: (tabId: string) => readonly QueueEntry[]) {}

  settle(tabId: string, entries: readonly QueueEntry[]): void {
    this.byUuid(tabId, entries)
    this.byText(tabId, entries)
  }

  private byUuid(tabId: string, entries: readonly QueueEntry[]): void {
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
      receipt.committed = true
      this.journal.changed(held)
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
      else held.receipt.committed = true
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
