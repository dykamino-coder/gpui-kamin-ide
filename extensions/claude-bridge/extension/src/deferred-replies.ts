import { MAX_PENDING_INVOKES } from '../../browser-client/src/invoke-policy'

// A slot belongs to one request in one document, from admission through reply
// delivery. Hidden replies retain their slot; accepted work is never evicted.
export interface InvokeTicket {
  readonly document: object
}

export interface DeferredReply {
  ticket: InvokeTicket
  /** The `invoke-reply` frame, exactly as it was first sent. */
  frame: Record<string, unknown>
  /** Reports the outcome of the later send (diagnostics only). */
  flushed: (accepted: boolean) => void
}

export const MAX_DEFERRED_REPLIES_PER_VIEW = MAX_PENDING_INVOKES

interface DocumentState {
  generation: string
  retired: boolean
  lastId: number
  slots: Set<InvokeTicket>
  replies: DeferredReply[]
}

export class DeferredReplies<V extends object> {
  private readonly byView = new WeakMap<V, DocumentState>()

  observe(view: V, generation: unknown, ended = false): void {
    if (typeof generation !== 'string' || !generation || generation.length > 256) return
    const current = this.byView.get(view)
    if (ended) {
      if (current?.generation === generation) {
        current.retired = true
        current.slots.clear()
        current.replies = []
      }
    } else if (current?.generation !== generation) {
      this.byView.set(view, { generation, retired: false, lastId: 0, slots: new Set(), replies: [] })
    }
  }

  reserve(view: V, generation: unknown, id: unknown): InvokeTicket | undefined {
    if (typeof generation !== 'string' || !generation || generation.length > 256
      || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return
    this.observe(view, generation)
    const state = this.byView.get(view)!
    if (state.retired || id <= state.lastId || state.slots.size >= MAX_DEFERRED_REPLIES_PER_VIEW) return
    state.lastId = id
    const ticket = { document: state }
    state.slots.add(ticket)
    return ticket
  }

  isCurrent(view: V, ticket: InvokeTicket): boolean {
    const state = this.byView.get(view)
    return !!state && state === ticket.document && !state.retired && state.slots.has(ticket)
  }

  release(view: V, ticket: InvokeTicket): void {
    if (this.isCurrent(view, ticket)) this.byView.get(view)!.slots.delete(ticket)
  }

  defer(view: V, entry: DeferredReply): void {
    if (this.isCurrent(view, entry.ticket)) this.byView.get(view)!.replies.push(entry)
  }

  /** Remove and return everything held for the view, oldest first. */
  take(view: V): DeferredReply[] {
    const state = this.byView.get(view)
    if (!state) return []
    const replies = state.replies
    state.replies = []
    return replies
  }

  /** Put entries a flush could not deliver back in front of newer ones. */
  restore(view: V, entries: DeferredReply[]): void {
    const state = this.byView.get(view)
    if (state) state.replies = [...entries.filter(entry => this.isCurrent(view, entry.ticket)), ...state.replies]
  }

  forget(view: V): void {
    this.byView.delete(view)
  }

  size(view: V): number {
    return this.byView.get(view)?.replies.length ?? 0
  }
}
