import type { SubmissionUpdate } from '@kamin/bridge-submissions'

/** @deprecated A held message no longer goes back after a time: it stays the
 *  tab's until its conversation is back (see ReconnectOutbox). Kept for API
 *  compatibility; nothing reads it. */
export const RECONNECT_HOLD_MS = 60_000

export const HOLD_WARNING = 'Not delivered yet: the chat is reconnecting. It is sent as soon as the chat is back.'
/** @deprecated Never emitted: a held message does not expire (see ReconnectOutbox). */
export const EXPIRED_WARNING =
  'Message not delivered: the chat did not reconnect within a minute. Your text was returned to the composer.'
export const CHANGED_WARNING =
  'Message not delivered: the chat reconnected to another conversation. Your text was returned to the composer.'
export const CLOSED_WARNING =
  'Message not sent: the chat closed while reconnecting. Your text was returned to the composer.'

export interface HeldMessage {
  original?: unknown
  id: string
  text: string
  /** The conversation the user wrote to; delivered only into that one. */
  conversationId: string
  action?: 'steer'
}

/**
 * Messages written while a chat with a known conversation reconnects (server
 * restart, network blip, a long outage). Without it they were refused back to
 * the composer and the user had to send again once the chat was back. Each one
 * stays here, the tab's own, until the reconnect of the SAME conversation takes
 * it (then the handoff keeps it until the server's receipt), or the user takes
 * it back (Escape, cancel, closing the tab). No timer gives it up: a release
 * or outage that outlasts the reconnect backoff (up to 30 s between attempts)
 * used to return the message that had waited longest while its chat was
 * already coming back, and with several tabs that was the first one written.
 */
export class ReconnectOutbox {
  private held = new Map<string, HeldMessage>()

  constructor(private readonly emit: (update: SubmissionUpdate) => void) {}

  hold(message: HeldMessage): void {
    if (this.held.has(message.id)) return
    this.held.set(message.id, { ...message })
    this.emit({ id: message.id, text: message.text, state: 'queued', cancelable: true, warning: HOLD_WARNING })
  }

  get empty(): boolean {
    return this.held.size === 0
  }

  has(id: string): boolean {
    return this.held.has(id)
  }

  steer(id: string): void {
    const item = this.held.get(id)
    if (item) item.action = 'steer'
  }

  /** All held messages in the order they were written; the outbox is empty after. */
  take(): HeldMessage[] {
    const all = [...this.held.values()]
    this.held.clear()
    return all
  }

  /** A send may synchronously return a refusal. Its listener can still
   *  cancel later messages. Leave newly held messages for the next pass. */
  *drain(): IterableIterator<HeldMessage> {
    for (const message of [...this.held.values()]) {
      if (this.held.get(message.id) !== message) continue
      this.held.delete(message.id)
      yield message
    }
  }

  cancel(id: string): HeldMessage | undefined {
    const item = this.held.get(id)
    this.held.delete(id)
    return item
  }
}
