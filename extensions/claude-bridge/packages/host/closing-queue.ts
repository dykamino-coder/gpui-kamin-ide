import { endSubmission, isFinal } from '@kamin/bridge-submissions'
import type { SubmissionJournal } from './submission-journal.js'
import type { Delivery } from './submission-state.js'
import type { Held } from './submission-window.js'

type ClosingItem = Pick<Held, 'receipt' | 'delivery'>

// A later prompt may still be on this host. Keep it behind the preceding
// attempts until their handoff ends. After a crash only this local suffix
// can return without proof from the old socket.
const waiting = new WeakSet<Delivery>()

export function canReturn(delivery: Delivery): boolean {
  return !waiting.has(delivery)
}

export function settled(receipt: Held['receipt']) {
  return isFinal(receipt) || receipt.fallbackQueue?.consumed || receipt.fallbackQueue?.dismissed
}

/** It was handed over, and neither an answer nor a doubt about it has come. */
export function inFlight({ receipt, delivery }: ClosingItem): boolean {
  return !!delivery?.attempt?.sent && !delivery.attempt.answered && !receipt.committed && receipt.state !== 'cancelled'
}

/** It was handed over, and the server has not said what became of it. */
export function awaitsAnswer({ receipt, delivery }: ClosingItem): boolean {
  return !!delivery?.attempt?.window && !delivery.attempt.answered && !receipt.fallbackQueue?.dismissed &&
    receipt.state === 'uncertain' && !receipt.committed
}

export function parkClosed(journal: SubmissionJournal, tab: string) {
  for (const h of journal.submissions.of(tab)) {
    // Never handed over: it waits for the chat to be opened again, with or without a connection now.
    if (h.delivery && !h.delivery.attempt?.sent && h.receipt.state === 'queued' && journal.chats.reopens(h.delivery)) {
      h.delivery.returning = true
      delete h.delivery.attempt
    }
    const attempt = h.delivery?.attempt
    // Explicit termination ends retries even if the socket has gone away.
    if (attempt?.sent || h.receipt.state !== 'queued' || h.delivery?.returning) {
      if (attempt) attempt.answered = true
      journal.detach(h)
    }
  }
}

/** A transfer can arrive after the view has disappeared, or after the
 * conversation has already reopened under another tab. The address and
 * attempt travel with the record through both transitions. */
export function closingQueue(journal: SubmissionJournal, tab: string, session: string) {
  const pending = new Map<string, Delivery['attempt']>()
  const local = new Set<Delivery>()
  for (const { receipt, delivery } of journal.submissions.of(tab)) {
    if (!(delivery?.chatKey || delivery?.conversation) || settled(receipt)) continue
    const attempt = delivery.attempt
    if (receipt.state === 'queued' && !attempt?.sent && !attempt?.answered) {
      delivery.returning = true
      delete delivery.attempt
      local.add(delivery)
    } else if (attempt?.session === session) {
      pending.set(receipt.id, attempt)
      Object.assign(receipt, endSubmission(receipt, { end: 'unconfirmed',
        warning: 'The chat closed before delivery was confirmed. Check the conversation before sending again.' }))
    }
  }
  if (!pending.size) return
  for (const delivery of local) waiting.add(delivery)

  return (ids: readonly string[]) => {
    const safe = new Set(ids)
    const withdraw = ({ receipt, delivery }: ClosingItem) => {
      if (!delivery || settled(receipt)) return false
      if (local.has(delivery)) return waiting.delete(delivery)
      if (!delivery.attempt || pending.get(receipt.id) !== delivery.attempt || !safe.has(receipt.id)) return false
      delivery.returning = true
      delete delivery.attempt
      Object.assign(receipt, { state: 'queued', warning: undefined, actions: [], cancelable: false })
      return true
    }
    // Journal order, not the order of ids in the reply, defines the draft.
    for (const item of journal.parked) withdraw(item)
    const resumed = new Set<string>()
    for (const held of journal.submissions.all()) {
      if (!withdraw(held)) continue
      journal.submissions.update(held, held.receipt)
      resumed.add(held.tabId)
    }
    journal.commit()
    for (const owner of resumed) journal.delivery?.resume(owner)
  }
}
