import type { SubmissionUpdate } from '@kamin/bridge-submissions'

/** Submissions awaiting a receipt or a safe reconnect. */
export class SubmissionLedger {
  protected readonly pending = new Map<string, SubmissionUpdate & { text: string; original?: unknown }>()
  protected readonly ready = new Set<string>()
  private inFlight = new Set<string>()
  /** Sent ids the server answered for; the rest may have died with their socket. */
  private confirmed = new Set<string>()

  constructor(protected readonly emit: (update: SubmissionUpdate) => void) {}

  /** A message went out on the socket; it is in flight until the server answers. */
  remember(id: string, text: string, original?: unknown): void {
    if (!this.pending.has(id)) this.pending.set(id, { id, text, original, state: 'queued' })
    if (!this.confirmed.has(id)) this.inFlight.add(id)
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
    this.inFlight.delete(update.id)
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
    return [...this.ready, ...this.inFlight]
  }

  replay(): void {
    for (const item of this.pending.values()) this.emit({ ...item })
  }

  /**
   * A new socket is authenticated. What went out on an earlier one without any
   * answer may have died with it (the server had already closed it). The same
   * server session keeps every id it took, so it gets them again under their
   * ids and drops a repeat; another session may have run them, so the user
   * checks the transcript and retries. Call before `resume`.
   */
  reattached(sameSession: boolean, send: (text: string, id: string, original?: unknown) => void): void {
    for (const item of [...this.pending.values()]) {
      if (this.ready.has(item.id) || item.retryable) continue
      if (this.confirmed.has(item.id)) {
        // A receipt of a vanished CLI, queued there or handed to its turn, cannot
        // be acted on in its replacement. Never assume the old CLI didn't take the text.
        if (sameSession || item.committed || item.uuid) continue
        this.confirmed.delete(item.id)
      }
      if (sameSession) {
        this.inFlight.add(item.id)
        send(item.text, item.id, item.original)
        continue
      }
      this.inFlight.delete(item.id)
      item.state = 'uncertain'
      item.retryable = true
      item.cancelable = true
      item.actions = ['push', 'cancel']
      item.warning =
        'The connection dropped before Bridge confirmed this message. Check the transcript, then retry or cancel.'
      this.emit({ ...item })
    }
  }

  resume(send: (text: string, id: string, original?: unknown) => void): void {
    for (const id of this.ready) {
      this.ready.delete(id)
      const item = this.pending.get(id)
      if (!item) continue
      this.inFlight.add(id)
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
      this.pending.delete(id)
      this.confirmed.delete(id)
      this.inFlight.delete(id)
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
      this.inFlight.add(id)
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
