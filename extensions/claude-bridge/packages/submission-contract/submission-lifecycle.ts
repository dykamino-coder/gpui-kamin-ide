// How a submission ends and how what it carried comes back to its draft.
// One module for every client of the Bridge library: the chat page (webview),
// the browser workspace host and the KaminIDE extension host. It holds no
// state of its own besides ReturnOnce, reads no disk, socket or DOM.
//
// A submission leaves the queue in exactly one of four ways (endSubmission):
//   delivered    the engine has it (a stored row, a completed command);
//   returned     it never reached an engine: a refusal, a wait that ran out,
//                a chat that closed. Its draft goes back to its owner, once;
//   unconfirmed  nobody can say (the socket, the server or the CLI went away
//                with it in flight). It is never sent again by itself: the
//                transcript settles it, or the user retries or cancels;
//   withdrawn    the user cancelled or dismissed it.
// An ended submission never ends again: a late or repeated frame cannot give
// a delivered message back, return one twice or revive a cancelled one.
//
// A returned message meets the draft of its owner by one rule (returnInto):
// what the user typed after sending is theirs and is never written over or
// merged with a refusal nobody asked back; that refusal stays whole with its
// host until the user takes it. A draft owner applies each return once
// (ReturnOnce), whichever tab or client the receipt arrives through.
import type { SubmissionUpdate } from './submission-queue.js'
import type { WorkspaceDraft } from './wire-types.js'

/** The outcome is known and never reverts. */
export function isFinal(receipt: SubmissionUpdate): boolean {
  return !!receipt.committed || !!receipt.rejected || receipt.state === 'read' || receipt.state === 'cancelled'
}

/** The engine has the message, by its stored row or its own word. A doubt about
 *  it (a lost server, a restarted host) ends here, with its warning and actions. */
export function delivered<T extends SubmissionUpdate>(receipt: T): T {
  if (receipt.state !== 'uncertain') return { ...receipt, committed: true, actions: [] }
  return { ...receipt, state: 'read', committed: true, cancelable: false, retryable: false, actions: [], warning: undefined }
}

export type SubmissionEnd =
  | { end: 'delivered' }
  | { end: 'returned'; warning: string; restore?: WorkspaceDraft }
  /** `retry`: the user may send it again under the same id (the server drops
   *  a repeat); `cancel`: the user may withdraw it. Neither: only Dismiss. */
  | { end: 'unconfirmed'; warning: string; retry?: boolean; cancel?: boolean }
  | { end: 'withdrawn' }

/** The receipt of a submission that ends this way. One that was delivered,
 *  returned or withdrawn comes back as it is. (`read` alone is the CLI's word
 *  that it took the message: a host that lost that CLI may still call it
 *  unconfirmed until the transcript shows it.) */
export function endSubmission<T extends SubmissionUpdate>(receipt: T, how: SubmissionEnd): T {
  if (receipt.committed || receipt.rejected || receipt.state === 'cancelled') return receipt
  switch (how.end) {
    case 'delivered':
      return delivered(receipt)
    case 'returned':
      return {
        ...receipt,
        state: 'cancelled',
        rejected: true,
        cancelable: false,
        retryable: false,
        actions: [],
        warning: how.warning,
        ...(how.restore ? { restore: how.restore } : {}),
      }
    case 'unconfirmed':
      return {
        ...receipt,
        state: 'uncertain',
        cancelable: !!how.cancel,
        actions: [
          ...(how.retry ? ['push' as const] : []),
          ...(how.cancel ? ['cancel' as const] : []),
          ...(!how.retry && !how.cancel ? ['dismiss' as const] : []),
        ],
        ...(how.retry ? { retryable: true } : {}),
        warning: how.warning,
      }
    case 'withdrawn':
      return {
        ...receipt,
        state: 'cancelled',
        retryable: false,
        cancelable: false,
        actions: [],
        warning: undefined,
      }
  }
}

/** Apply the same ordering before returning a draft on the host and before
 * updating a page. A kept-draft notice resolves a separate user action. */
export function obsoleteSubmission(previous: SubmissionUpdate | undefined, next: SubmissionUpdate): boolean {
  if (!previous || next.kept !== undefined || next.actionRejected || next.left) return false
  if (previous.committed || previous.fallbackQueue?.consumed) {
    if (next.rejected || next.state === 'cancelled') return true
    if (next.state === 'uncertain' || next.state === 'queued' || next.state === 'sending' || next.state === 'native')
      return true
  }
  if (previous.rejected || previous.state === 'cancelled') return true
  return (
    previous.state === 'read' &&
    !!next.snapshot &&
    (next.state === 'queued' || next.state === 'sending' || next.state === 'native')
  )
}

/** Why a message was written back into a draft: a refusal, or the user
 *  taking the terminal queue back. */
export type ReturnKind = 'refusal' | 'queue'

/** A receipt whose message a draft already took back (the draft write is
 *  recorded before the ledger's): the row closes without ever claiming that
 *  the engine cancelled a terminal fallback, which may still reach the CLI. */
export function reconcileReturn(receipt: SubmissionUpdate, kind: ReturnKind | undefined): void {
  if (!kind || receipt.committed) return
  if (kind === 'queue') {
    if (receipt.fallbackQueue) receipt.fallbackQueue = { ...receipt.fallbackQueue, dismissed: true }
  } else {
    receipt.state = 'cancelled'
    receipt.rejected = true
    receipt.kept = null
  }
}

/** What the returns of a draft put at its top so far. */
export interface ReturnedBlock {
  text: string
  attachments: number
}
const join = (a: string, b: string): string => (a && b ? `${a}\n${b}` : a || b)

/** A returned message was written before what the composer holds now, so it
 * goes in front of it; returns that follow each other keep their own order
 * (after the block the previous ones put there, while it is unedited). */
export function withReturned(
  draft: WorkspaceDraft,
  returned: WorkspaceDraft,
  block?: ReturnedBlock,
): { draft: WorkspaceDraft; block: ReturnedBlock } {
  const continues =
    !!block &&
    block.attachments <= draft.attachments.length &&
    (!block.text ||
      draft.text === block.text ||
      (draft.text[block.text.length] === '\n' && draft.text.startsWith(block.text)))
  const head = continues ? block!.text : ''
  let rest = draft.text.slice(head.length)
  if (head && rest.startsWith('\n')) rest = rest.slice(1)
  const at = continues ? block!.attachments : 0
  let attachments = draft.attachments
  if (returned.attachments.length) {
    const held = new Set(attachments.map((item) => item.path))
    const fresh = returned.attachments.filter((item) => {
      if (held.has(item.path)) return false
      held.add(item.path)
      return true
    })
    if (fresh.length) attachments = [...attachments.slice(0, at), ...fresh, ...attachments.slice(at)]
  }
  const text = join(head, returned.text)
  return {
    draft: { text: join(text, rest), attachments },
    block: {
      text,
      attachments: at + (attachments.length - draft.attachments.length),
    },
  }
}

const sameFiles = (a: WorkspaceDraft, b: WorkspaceDraft): boolean =>
  a.attachments.length === b.attachments.length &&
  a.attachments.every((item, i) => item.path === b.attachments[i]!.path)

export type Returned =
  /** The message is in the draft now. */
  | { verdict: 'put'; draft: WorkspaceDraft; block: ReturnedBlock }
  /** The draft already holds exactly this message: nothing to write. */
  | { verdict: 'held' }
  /** The draft holds newer input: it stays as it is and the message stays
   *  whole with its host until the user takes it. */
  | { verdict: 'keep' }

/** Why a refusal was kept instead of put into the input. */
export const NEWER_INPUT = 'the input holds what was written after this message was sent'

/** The one way a returned message meets its owner's draft. `asked`: the user
 *  took it back (Escape, Put back), so it joins the draft in front of what is
 *  there. Unasked, a refusal goes into an empty draft, after earlier returns
 *  nobody edited, or in front of a draft nobody edited since the message was
 *  sent (`unedited`: the owner knows the draft's revision at the send). Only
 *  what was written after the send is newer input. */
export function returnInto(
  draft: WorkspaceDraft,
  returned: WorkspaceDraft,
  block: ReturnedBlock | undefined,
  asked: boolean,
  unedited = false,
): Returned {
  if (!asked) {
    if (draft.text === returned.text && sameFiles(draft, returned)) return { verdict: 'held' }
    const untouched = !!block && draft.text === block.text && draft.attachments.length === block.attachments
    const empty = !draft.text.trim() && !draft.attachments.length
    if (!empty && !untouched && !unedited) return { verdict: 'keep' }
    if (empty && draft.text) draft = { text: '', attachments: draft.attachments }
  }
  return { verdict: 'put', ...withReturned(draft, returned, block) }
}

/** Each return is applied once per draft owner, whichever tab, page or
 *  client its receipt arrives through. Bounded: the oldest are forgotten. */
export class ReturnOnce {
  private readonly taken = new Map<string, string>()
  constructor(private readonly limit = 4096) {}

  /** True the first time this owner sees this return. */
  take(owner: string, id: string): boolean {
    const key = JSON.stringify([owner, id])
    if (this.taken.has(key)) return false
    this.taken.set(key, owner)
    if (this.taken.size > this.limit) this.taken.delete(this.taken.keys().next().value!)
    return true
  }

  /** The owner is gone (its tab closed): its ids may be used again. */
  forget(owner: string): void {
    for (const [key, held] of this.taken) if (held === owner) this.taken.delete(key)
  }
}
