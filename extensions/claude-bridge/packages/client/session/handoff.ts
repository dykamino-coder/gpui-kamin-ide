import type { SubmissionUpdate } from '@kamin/bridge-submissions'

type Attempt = { session: string; window?: string | undefined; answered?: boolean }
type Inventory = { sessionId?: string | undefined; receiptWindow?: string; known?: readonly string[] }

/** Absence proves non-delivery only within an uninterrupted receipt window. A chat that slept keeps its window
 *  while each opening gives it another session. */
export function canReplay(attempt: Attempt | undefined, inventory: Inventory, id: string,
  conversation: string, current: string | null): boolean {
  return !!conversation && conversation === current && !!attempt?.window && !attempt.answered &&
    attempt.window === inventory.receiptWindow &&
    !!inventory.known && !inventory.known.includes(id)
}

// Restoring an edit does not authorize transmission. The CLI may have
// changed while preserving the chat, or the server may have explicitly
// continued its journal under a successor id. Check the folder separately.
export function canRestore(original: string | undefined, current: string | undefined,
  continuedFrom: readonly string[] | undefined) {
  if (!original) return false
  return current === original || !!continuedFrom?.includes(original)
}

type Destination = { session: string; conversation: string }
type Resend = (text: string, id: string, original?: unknown) => void

/** Submissions awaiting a receipt or a safe reconnect. */
export class SubmissionLedger {
  protected readonly pending = new Map<string, SubmissionUpdate & { text: string; original?: unknown }>()
  protected readonly ready = new Set<string>()
  private readonly attempts = new Map<string, (Attempt & Destination) | undefined>()
  private readonly checking = new Set<string>()
  /** Sent ids the server answered for; the rest may have died with their socket. */
  private confirmed = new Set<string>()

  constructor(protected readonly emit: (update: SubmissionUpdate) => void) {}

  /** A message went out on the socket; it is in flight until the server answers. */
  remember(id: string, text: string, original?: unknown, attempt?: Attempt & Destination): void {
    if (!this.pending.has(id)) this.pending.set(id, { id, text, original, state: 'queued' })
    if (!this.confirmed.has(id)) this.attempts.set(id, attempt)
  }

  get empty(): boolean {
    return this.pending.size === 0
  }

  /** The draft a remembered submission was sent from, while it is pending. */
  original(id: string): unknown {
    const item = this.pending.get(id)
    return item?.original ?? (item ? { text: item.text, attachments: [] } : undefined)
  }

  receive(update: SubmissionUpdate): void {
    if (!update.id) return
    this.attempts.delete(update.id)
    if (['read', 'cancelled', 'fallback'].includes(update.state ?? '')) {
      this.pending.delete(update.id)
      this.ready.delete(update.id)
      this.confirmed.delete(update.id)
      return
    }
    this.confirmed.add(update.id)
    const previous = this.pending.get(update.id)
    if (previous || update.text)
      this.pending.set(update.id, {
        ...previous,
        ...update,
        text: previous?.text ?? update.text!,
        retryable: false,
      })
  }

  /** A snapshot may race the new session's first receipts. */
  tracked(): string[] {
    return [...this.ready, ...this.attempts.keys()]
  }

  replay(): void {
    for (const item of this.pending.values()) this.emit({ ...item })
  }

  /** A created frame establishes the transport only. Wait for its inventory. */
  reattached(sameSession: boolean): void {
    this.checking.clear()
    for (const item of [...this.pending.values()]) {
      if (this.ready.has(item.id) || item.retryable || item.committed || item.uuid) continue
      if (this.confirmed.has(item.id) && sameSession) continue
      if (sameSession && this.attempts.get(item.id)?.window) this.checking.add(item.id)
      else this.uncertain(item.id)
    }
  }

  get awaitingInventory() { return this.checking.size > 0 }

  inventory(frame: Inventory, destination: Destination | undefined, send: Resend): void {
    const waiting = [...this.checking]
    this.checking.clear()
    for (const id of waiting) {
      const item = this.pending.get(id)
      const attempt = this.attempts.get(id)
      if (!item || !attempt) continue
      if (frame.known?.includes(id)) {
        this.confirmed.add(id)
        this.attempts.delete(id)
      } else if (destination && destination.session === frame.sessionId &&
          canReplay(attempt, frame, id, attempt.conversation, destination.conversation)) {
        send(item.text, id, item.original)
      } else this.uncertain(id)
    }
  }

  private uncertain(id: string) {
    const item = this.pending.get(id)!
    this.confirmed.delete(id)
    this.attempts.delete(id)
    item.state = 'uncertain'
    item.retryable = true
    item.cancelable = true
    item.actions = ['push', 'cancel']
    item.warning =
      'The connection dropped before Bridge confirmed this message. Check the transcript, then retry or cancel.'
    this.emit({ ...item })
  }

  resume(send: (text: string, id: string, original?: unknown) => void): void {
    for (const id of this.ready) {
      this.ready.delete(id)
      const item = this.pending.get(id)
      if (!item) continue
      this.attempts.set(id, undefined)
      item.warning = undefined
      item.actions = []
      this.emit({ ...item })
      send(item.text, id, item.original)
    }
  }

  /** Only a confirmed handoff proves the old CLI never took this message. */
  waitingForTransfer(id: string): { text: string; original?: unknown } | undefined {
    return this.ready.has(id) ? this.pending.get(id) : undefined
  }

  action(
    id: string,
    action: string,
    connected: boolean,
    send: (text: string, id: string, original?: unknown) => void,
  ): boolean {
    const item = this.pending.get(id)
    if (!item || (!this.ready.has(id) && !item.retryable)) return false
    if (action === 'cancel') {
      this.ready.delete(id)
      this.attempts.delete(id)
      this.pending.delete(id)
      this.confirmed.delete(id)
      this.emit({
        ...item,
        state: 'cancelled',
        retryable: false,
        cancelable: false,
        actions: [],
        warning: undefined,
      })
    } else if (action === 'push' && connected) {
      this.confirmed.delete(id)
      item.state = 'queued'
      item.retryable = false
      item.actions = []
      item.warning = undefined
      this.ready.delete(id)
      this.attempts.set(id, undefined)
      this.emit({ ...item })
      send(item.text, id, item.original)
    } else if (action === 'push') {
      item.warning = 'Reconnect this tab before retrying delivery.'
      this.emit({ ...item })
    }
    return true
  }
}

/** Only a tab can deliberately transfer pending messages to another CLI. */
export class SubmissionHandoff extends SubmissionLedger {
  end(transferable: readonly string[], confirmed: boolean): void {
    const safe = new Set(transferable)
    for (const item of this.pending.values()) {
      // A repeated Disconnect while offline must retain the first handoff.
      if (this.ready.has(item.id) || item.retryable) continue
      if (safe.has(item.id)) {
        item.state = 'queued'
        item.cancelable = true
        item.actions = ['cancel']
        item.warning = 'Waiting to reconnect before delivering this message.'
        this.ready.add(item.id)
      } else {
        item.state = 'uncertain'
        item.retryable = true
        item.cancelable = true
        item.actions = ['push', 'cancel']
        item.warning = confirmed
          ? 'The previous CLI session ended before delivery was confirmed. Check the transcript, then retry or cancel.'
          : 'The previous server did not confirm the handoff. Check the transcript, then retry or cancel.'
      }
      this.emit({ ...item })
    }
  }
}
