// An accepted message and the draft it was sent from are one fact. The ledger
// records which draft (its revision and digest) before the send goes on; once
// that is on disk the draft is cleared in the same call. A stop between the
// two writes is settled when the chat comes back: the ledger wins, and a
// draft still holding exactly that revision is cleared then. A newer revision
// is the user's next text and stays.
import { sentSource, type NativeDrafts } from '@kamin/bridge-host/main/ipc/drafts'
import type { NativeSubmissions } from '@kamin/bridge-host/main/native-submissions'

/** `NativeSubmissions.accept` for a send, clearing the draft it came from. */
export function acceptSent(
  submissions: Pick<NativeSubmissions, 'accept' | 'submissionDraft'>,
  drafts: Pick<NativeDrafts, 'sentFrom' | 'clearSent'> & Partial<Pick<NativeDrafts, 'expectSent' | 'forgetSent' | 'returnQueue' | 'sent'>> | undefined,
  channel: string,
  args: unknown[],
): boolean {
  const tabId = args[0]
  if (channel === 'session:escape' && typeof tabId === 'string') {
    drafts?.forgetSent?.(tabId)
    // Capture original drafts before dismissal can evict their receipts. A
    // second view may still be showing rows the first has already returned.
    if (args[2] === 'restore' && Array.isArray(args[1])) {
      const ids: string[] = []
      const items = []
      for (const id of new Set(args[1])) {
        if (typeof id !== 'string') continue
        const item = submissions.submissionDraft(tabId, id, true)
        if (!item) continue
        ids.push(id)
        items.push(item)
      }
      // Failure leaves the rows retryable. Escape still stops the active turn.
      args = [tabId, items.length && drafts?.returnQueue?.(tabId, items, ids) ? ids : []]
    }
  }
  const source =
    channel === 'pty-submit-text' && typeof tabId === 'string' && typeof args[1] === 'string'
      ? sentSource(args[1], args[3])
      : undefined
  const draft = source && drafts?.sentFrom(tabId as string, source)
  const accepted = submissions.accept({ kind: 'send', channel, args }, draft)
  if (accepted && draft) drafts?.clearSent(tabId as string, draft)
  // Sent before the page's save of it landed: that save is cleared when it does.
  else if (accepted && source) drafts?.expectSent?.(tabId as string, source)
  // After its draft was settled: only what is written from here on is newer than it.
  if (accepted && source && typeof args[2] === 'string' && args[2]) drafts?.sent?.(tabId as string, args[2])
  return accepted
}

/** A chat bound to its tab gets back its ledger, and the ledger settles the
 *  drafts its accepted messages were sent from. */
export function bindSentDrafts(
  submissions: Pick<NativeSubmissions, 'bound'>,
  drafts: Pick<NativeDrafts, 'onBound' | 'clearSent'>,
): void {
  drafts.onBound((tabId) => {
    for (const sent of submissions.bound(tabId)) drafts.clearSent(tabId, sent)
  })
}
