import { InvokeDeadline, INVOKE_DEADLINE_MS, MAX_PENDING_INVOKES } from '../../browser-client/src/invoke-policy'

// A slot belongs to one request in one document, from admission through reply
// delivery. Hidden replies retain their slot; accepted work is never evicted.
export interface InvokeTicket {
  readonly document: object
  readonly id: number
  deadline?: InvokeDeadline
  bytes: number
  phase?: Record<string, unknown>
  deliveringPhase?: Promise<void>
}

export interface DeferredReply {
  ticket: InvokeTicket
  /** The response, or an explicit failure when deferred storage cannot hold it. */
  frame: Record<string, unknown>
  /** Reports the outcome of the later send (diagnostics only). */
  flushed: (accepted: boolean) => void
}

export const MAX_DEFERRED_REPLIES_PER_VIEW = MAX_PENDING_INVOKES
const MAX_DEFERRED_BYTES = 8 * 1024 * 1024
// Leave space for one compact delivery failure per admitted request.
const PAYLOAD_BYTES = MAX_DEFERRED_BYTES - MAX_PENDING_INVOKES * 1024

interface DocumentState {
  generation: string
  retired: boolean
  lastId: number
  slots: Map<number, InvokeTicket>
  replies: Map<number, DeferredReply>
  bytes: number
  retiredGenerations: Set<string>
}

export class DeferredReplies<V extends object> {
  private readonly byView = new WeakMap<V, DocumentState>()

  private retire(state: DocumentState): void {
    state.retired = true
    state.retiredGenerations.add(state.generation)
    for (const ticket of state.slots.values()) ticket.deadline?.dispose()
    state.slots.clear()
    state.replies.clear()
    state.bytes = 0
  }

  observe(view: V, generation: unknown, ended = false): void {
    if (typeof generation !== 'string' || !generation || generation.length > 256) return
    const current = this.byView.get(view)
    if (ended) {
      if (current?.generation === generation) this.retire(current)
      else if (current) current.retiredGenerations.add(generation)
      else this.byView.set(view, { generation, retired: true, lastId: 0, slots: new Map(), replies: new Map(), bytes: 0,
        retiredGenerations: new Set([generation]) })
    } else if (current?.generation !== generation && !current?.retiredGenerations.has(generation)) {
      if (current) this.retire(current)
      this.byView.set(view, { generation, retired: false, lastId: 0, slots: new Map(), replies: new Map(), bytes: 0,
        retiredGenerations: current?.retiredGenerations ?? new Set() })
    }
  }

  reserve(view: V, generation: unknown, id: unknown): InvokeTicket | undefined {
    if (typeof generation !== 'string' || !generation || generation.length > 256
      || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return
    this.observe(view, generation)
    const state = this.byView.get(view)!
    if (state.generation !== generation || state.retired || id <= state.lastId || state.slots.size >= MAX_DEFERRED_REPLIES_PER_VIEW) return
    state.lastId = id
    const ticket: InvokeTicket = { document: state, id, bytes: 0 }
    state.slots.set(id, ticket)
    ticket.deadline = new InvokeDeadline(INVOKE_DEADLINE_MS + 5000, () => this.release(view, ticket))
    return ticket
  }

  isCurrent(view: V, ticket: InvokeTicket): boolean {
    const state = this.byView.get(view)
    return !!state && state === ticket.document && !state.retired && state.slots.get(ticket.id) === ticket
  }

  release(view: V, ticket: InvokeTicket): void {
    if (!this.isCurrent(view, ticket)) return
    const state = this.byView.get(view)!
    ticket.deadline?.dispose()
    state.slots.delete(ticket.id)
    state.bytes -= ticket.bytes
    state.replies.delete(ticket.id)
    ticket.bytes = 0
  }

  releaseRequest(view: V, generation: unknown, id: unknown): void {
    const ticket = this.request(view, generation, id)
    if (ticket) this.release(view, ticket)
  }

  request(view: V, generation: unknown, id: unknown): InvokeTicket | undefined {
    const state = this.byView.get(view)
    if (!state || state.generation !== generation || typeof id !== 'number') return
    return state.slots.get(id)
  }

  phases(view: V): InvokeTicket[] {
    return [...(this.byView.get(view)?.slots.values() ?? [])].filter(ticket => ticket.phase)
  }

  defer(view: V, entry: DeferredReply): void {
    if (!this.isCurrent(view, entry.ticket)) return
    const state = this.byView.get(view)!
    let bytes: number
    try { bytes = Buffer.byteLength(JSON.stringify(entry.frame)) }
    catch { bytes = MAX_DEFERRED_BYTES }
    if (state.bytes + bytes > PAYLOAD_BYTES) {
      entry.frame = { kind: 'invoke-reply', id: entry.ticket.id, generation: state.generation, ok: false,
        errorCode: 'REPLY_CAPACITY', error: 'Deferred response capacity exceeded; operation outcome may be unknown' }
      bytes = Buffer.byteLength(JSON.stringify(entry.frame))
    }
    entry.ticket.bytes = bytes
    state.bytes += bytes
    state.replies.set(entry.ticket.id, entry)
  }

  /** Remove and return everything held for the view, oldest first. */
  take(view: V): DeferredReply[] {
    const state = this.byView.get(view)
    if (!state) return []
    const replies = [...state.replies.values()]
    state.replies.clear()
    return replies
  }

  /** Put entries a flush could not deliver back in front of newer ones. */
  restore(view: V, entries: DeferredReply[]): void {
    const state = this.byView.get(view)
    if (state) state.replies = new Map([
      ...entries.filter(entry => this.isCurrent(view, entry.ticket)).map(entry => [entry.ticket.id, entry] as const),
      ...state.replies,
    ])
  }

  forget(view: V): void {
    const state = this.byView.get(view)
    if (state) this.retire(state)
    this.byView.delete(view)
  }

  size(view: V): number {
    return this.byView.get(view)?.replies.size ?? 0
  }
}
