import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { warnLog } from '../logging'

interface ReplayPolicy<T> {
  gap(dropped: number): T
  isCompletion(event: T): boolean
}

// Typed fan-out of one session's normalized events. Listeners are isolated
// from each other; once closed the stream drops further events, so a late
// notification from a dying engine process cannot reach a retired consumer.
//
// Events emitted before the first subscriber are held (bounded) and handed
// to it: a session emits `session.started` and replays early engine frames
// while it is being created, before its caller can subscribe.

export class EventStream<T> {
  private readonly listeners = new Set<(event: T) => void>()
  private pending: T[] | undefined = []
  private ended = false
  private dropped = 0
  private completion: T | undefined
  private last: T | undefined

  constructor(
    private readonly onListenerError?: (error: unknown) => void,
    private readonly maxPending = 10_000,
    private readonly replay?: ReplayPolicy<T>,
  ) {}

  get closed(): boolean {
    return this.ended
  }

  subscribe(listener: (event: T) => void): () => void {
    const held = this.pending
    const completion = this.completion
    const last = this.last
    const dropped = this.dropped
    this.pending = undefined
    this.completion = undefined
    this.last = undefined
    this.dropped = 0
    if (held) for (const event of held) this.deliver(listener, event)
    if (dropped && this.replay) this.deliver(listener, this.replay.gap(dropped))
    if (completion !== undefined) this.deliver(listener, completion)
    if (last !== undefined) this.deliver(listener, last)
    if (this.ended) return () => {}
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(event: T): void {
    if (this.ended) return
    if (this.pending) {
      if (this.pending.length < this.maxPending) this.pending.push(event)
      else if (this.replay?.isCompletion(event)) {
        if (this.completion !== undefined) this.dropped++
        this.completion = event
      } else this.dropped++
      return
    }
    for (const listener of [...this.listeners]) this.deliver(listener, event)
  }

  private deliver(listener: (event: T) => void, event: T): void {
    try {
      listener(event)
    } catch (error) {
      if (this.onListenerError) this.onListenerError(error)
      else warnLog('engine event listener failed', { error: String(error) })
    }
  }

  /** Emits `last` (if given) and releases every listener. Idempotent. */
  close(last?: T): void {
    if (this.ended) return
    // Session termination is retained independently of the bounded frame queue.
    if (last !== undefined) {
      if (this.pending) this.last = last
      else this.emit(last)
    }
    this.ended = true
    this.listeners.clear()
  }
}

/** Both adapters expose the same explicit boundary when early history is incomplete. */
export function agentEventStream(threadId: () => string, now: () => number = Date.now): EventStream<AgentEvent> {
  return new EventStream<AgentEvent>(undefined, 10_000, {
    gap: (droppedEvents) => ({ kind: 'stream.gap', threadId: threadId(), at: now(), droppedEvents }),
    isCompletion: (event) => event.kind === 'turn.completed',
  })
}
