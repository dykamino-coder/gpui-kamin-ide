import type { ClientMessage } from './client-frames.js'
import type { SubmitFrame } from '../transport/frames.js'
// SubmissionDesk: one user message from send to its final receipt. It owns the
// two queues of a session (sent-but-unconfirmed, held-while-reconnecting) and
// the rules of what is sent, held, re-sent or returned to the composer.
import { SubmissionContractError, type SubmissionAction, type SubmissionReceipt, type SubmissionUpdate } from '@kamin/bridge-submissions'
import { SubmissionLedger } from './handoff.js'
import { CHANGED_WARNING, ReconnectOutbox } from './outbox.js'
import { newId } from './util.js'

export const RECONNECTING_REFUSAL = 'Message not sent: the chat is reconnecting. Your text was returned to the composer.'
const RETURNED_BY_CANCEL = 'Not sent: you cancelled this message.'
export const RETURNED_BY_ESCAPE = 'Not sent: Escape stopped the turn before this message went.'
export const UNREADABLE_REFUSAL = 'Message not sent: the Bridge server cannot read it in its format. Your text was returned to the composer.'
export const ACTION_NOT_SENT = 'Not done: this action did not reach the Bridge server.'

export type { SubmissionAction }

/** The wire send of the shared contract; the original draft is checked (and
 *  a malformed one dropped) by the contract's serializer on the way out. */
export type { SubmitFrame } from '../transport/frames.js'

/** A server receipt as it arrives on the session socket, already validated. */
export type ReceiptFrame = SubmissionReceipt

/** The owner's side of the desk. Callbacks are looked up at each call. */
export interface DeskHost {
  destination?(): { session: string; conversation: string }
  /** Publish one row to the views. */
  emit(update: SubmissionUpdate): void
  /** A refused message: keep its draft for a composer. `drafts` are candidates, best first. */
  keep(id: string, text: string, drafts: readonly unknown[]): void
  /** Put a submit frame on the open socket; throws when the transport refuses it. */
  transmit(frame: SubmitFrame): void
  /** Best effort frame (submission actions); false when it was not sent. */
  send(frame: ClientMessage): boolean
  /** The owner's whole submit path, used for every re-send. */
  resubmit(text: string, id: string, original?: unknown): void
  /** Closed for good: nothing is sent or returned. */
  closed(): boolean
  /** Messages are refused at once (identity on hold, session handoff running). */
  refusing(): boolean
  /** The session is confirmed and its socket open. */
  ready(): boolean
  /** The conversation a message may wait for while reconnecting, or null. */
  holdFor(): string | null
}

export class SubmissionDesk {
  private window?: { session: string; generation: string } | undefined
  // Only the journal may replay these IDs. Retain the original for live refusals.
  private originals = new Map<string, unknown>()
  readonly outbox: ReconnectOutbox

  constructor(private readonly host: DeskHost, readonly handoff = new SubmissionLedger((update) => host.emit(update))) {
    this.outbox = new ReconnectOutbox((update) => this.host.emit(update))
  }

  /** No message is held, in flight or without its final receipt. */
  get idle(): boolean {
    return this.outbox.empty && this.handoff.empty
  }

  /** Send one message, hold it for its reconnecting conversation, or return it.
   *  False when it was returned (or the desk is closed). */
  submit(text: string, id?: string, original?: unknown, journaled = false): boolean {
    if (this.host.closed()) return false
    const reject = (): void => this.refuse(id ?? newId(), text, RECONNECTING_REFUSAL, original)
    if (this.host.refusing()) {
      reject()
      return false
    }
    if (!this.host.ready() || (!journaled && this.handoff.awaitingInventory)) {
      if (journaled) return false
      // The chat's own conversation is reconnecting (server restart, network):
      // the message waits for it, visibly, and goes out once it is back.
      const conversationId = this.host.holdFor()
      if (id && conversationId) {
        this.outbox.hold({ id, text, conversationId, original })
        return true
      }
      reject()
      return false
    }
    try {
      this.host.transmit({
        type: 'session:submitText',
        data: text,
        submissionId: id,
        ...(original === undefined ? {} : { submissionContext: { original } }),
      })
    } catch (error) {
      if (error instanceof SubmissionContractError) this.refuse(id ?? newId(), text, UNREADABLE_REFUSAL, original)
      else reject()
      return false
    }
    if (id && journaled) this.originals.set(id, original)
    else if (id) {
      const route = this.host.destination?.()
      const window = this.window?.session === route?.session ? this.window?.generation : undefined
      this.handoff.remember(id, text, original, route && { ...route, window })
    }
    return true
  }

  /** Refuse a message: its draft waits for a composer, and the views say why. */
  refuse(id: string, text: string, warning: string, original?: unknown): void {
    this.host.keep(id, text, [original])
    const update: SubmissionUpdate = {
      id,
      text,
      state: 'cancelled',
      rejected: true,
      cancelable: false,
      retryable: false,
      warning,
    }
    this.handoff.receive(update)
    this.host.emit(update)
  }

  /** Return every held message with `warning` (Escape, closed tab). */
  returnHeld(warning: string): void {
    for (const held of this.outbox.take()) this.refuse(held.id, held.text, warning, held.original)
  }

  /** The session is back: send what waited, in order, into `conversationId` only. */
  flush(conversationId: string | null): void {
    if (this.handoff.awaitingInventory) return
    for (const held of this.outbox.drain()) {
      if (conversationId !== null && conversationId === held.conversationId) {
        this.host.resubmit(held.text, held.id, held.original)
        if (held.action) this.action(held.id, held.action)
      } else this.refuse(held.id, held.text, CHANGED_WARNING, held.original)
    }
  }

  /** Only an explicit handoff permits immediate transfer to a new socket. */
  reattach(sameSession: boolean): void {
    const resend = (text: string, id: string, original?: unknown) => this.host.resubmit(text, id, original)
    this.window = undefined
    this.handoff.reattached(sameSession)
    this.handoff.resume(resend)
  }

  /** A user action on a row; `connected` says whether a retry can go out now. */
  action(id: string, action: SubmissionAction, connected = this.host.ready(), dialogEpoch?: string): void {
    if (action === 'cancel') {
      const held = this.outbox.cancel(id) ?? this.handoff.waitingForTransfer(id)
      if (held) return this.refuse(id, held.text, RETURNED_BY_CANCEL, held.original)
    }
    if (this.outbox.has(id)) {
      if (action === 'steer') this.outbox.steer(id)
      // Send now / interrupt cannot run before the chat is back; it is sent then anyway.
      return
    }
    if (
      action !== 'close-dialog' &&
      action !== 'dismiss' &&
      this.handoff.action(id, action, connected, (text, sid, original) => this.host.resubmit(text, sid, original))
    )
      return
    // Not sent while the session is up (the server's format lacks it): the row says so.
    if (!this.host.send({ type: 'session:submission-action', id, action, ...(dialogEpoch ? { dialogEpoch } : {}) }) && connected)
      this.host.emit({ id, actionRejected: true, warning: ACTION_NOT_SENT })
  }

  /** A server receipt: keep a live refusal's draft before anything forgets it,
   *  record the state, and return the frame as views should see it. */
  receipt<R extends ReceiptFrame>(msg: R): R {
    if (msg.receiptWindow && msg.sessionId)
      this.window = { session: msg.sessionId, generation: msg.receiptWindow }
    if (msg.known) {
      const destination = this.host.destination?.()
      const waiting = this.handoff.awaitingInventory
      this.handoff.inventory(msg, destination, (text, id, original) => this.host.resubmit(text, id, original))
      if (waiting) this.flush(destination?.conversation ?? null)
      const known = new Set(msg.known)
      for (const id of this.originals.keys()) if (!known.has(id)) this.originals.delete(id)
    }
    if (msg.rejected && !msg.snapshot && !msg.actionRejected && msg.id)
      this.host.keep(msg.id, String(msg.text ?? ''), [msg.restore, this.originals.get(msg.id) ?? this.handoff.original(msg.id)])
    if (this.originals.has(msg.id)) {
      if (msg.committed || ['read', 'cancelled', 'fallback'].includes(msg.state ?? '')) this.originals.delete(msg.id)
    } else if (!msg.actionRejected) this.handoff.receive(msg)
    let view: R = { ...msg, retryable: false }
    if (view.known) view = { ...view, known: [...new Set([...view.known, ...this.handoff.tracked()])] }
    return view
  }
}
