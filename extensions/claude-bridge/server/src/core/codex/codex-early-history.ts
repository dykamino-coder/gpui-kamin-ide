// ============================================================================
// Notifications of threads that nobody has attached yet.
//
// A thread's first notifications can be dispatched before the caller has
// processed the thread/start response (both arrive on one ordered stream).
// They are kept here, bounded, and replayed on attach. Whatever had to be
// forgotten is remembered as lost: a thread with a lost history must not look
// idle to the chat that opens it.
// ============================================================================
import { warnLog } from '../logging'
import type { ThreadSink } from './codex-host-contracts'

type Frame = { method: string; params: unknown; emittedAtMs: unknown; order: number }
export type EarlyThread = {
  parent?: string
  frames: Frame[]
  dropped: number
  historyLost: boolean
  nextOrder: number
  started?: Frame
  completion?: Frame
}

export interface EarlyHistoryLimits {
  maxBufferedPerThread?: number
  maxBufferedThreads?: number
}

export class EarlyHistory {
  private readonly threads = new Map<string, EarlyThread>()
  /** Threads that were attached here and left: their later frames are dropped. */
  private readonly left = new Set<string>()
  // A single conservative tombstone bounds memory even if arbitrarily many
  // unknown threads arrive. Missing history after eviction cannot look idle.
  private evicted = false

  constructor(
    private readonly limits: EarlyHistoryLimits,
    /** A thread's kept frames were given up for a newer thread. */
    private readonly onEvicted: (threadId: string) => void,
  ) {}

  /** Nothing was forgotten: a thread without kept frames really has none. */
  get complete(): boolean {
    return !this.evicted
  }

  get maxThreads(): number {
    return Math.max(1, this.limits.maxBufferedThreads ?? 32)
  }

  of(threadId: string): EarlyThread | undefined {
    return this.threads.get(threadId)
  }

  hasLeft(threadId: string): boolean {
    return this.left.has(threadId)
  }

  /** Frames of this thread may have been forgotten, whatever is kept now. */
  isLost(threadId: string): boolean {
    return this.threads.get(threadId)?.historyLost ?? (this.evicted && !this.left.has(threadId))
  }

  forget(threadId: string): void {
    this.threads.delete(threadId)
  }

  /** Someone owns the thread again. */
  returned(threadId: string): void {
    this.left.delete(threadId)
  }

  leave(threadId: string): void {
    this.left.add(threadId)
    if (this.left.size <= 1_000) return
    this.left.delete(this.left.values().next().value!)
    // Once a tombstone is forgotten, an unknown ID may be an old thread.
    // Stop admitting new histories on this host rather than resurrecting it.
    this.evicted = true
    warnLog('Codex detached-thread history evicted; new threads require a fresh host')
  }

  /** Keeps one frame. `historyLost` is what a reservation of the thread knows. */
  keep(threadId: string, method: string, params: unknown, emittedAtMs: unknown, historyLost?: boolean): EarlyThread {
    const pending = this.threads.get(threadId) ?? this.open(threadId, historyLost ?? this.evicted)
    const frame = { method, params, emittedAtMs, order: pending.nextOrder++ }
    if (pending.frames.length < Math.max(0, this.limits.maxBufferedPerThread ?? 1_000)) pending.frames.push(frame)
    else if (method === 'turn/started' || method === 'turn/completed') {
      const boundary = method === 'turn/started' ? 'started' : 'completion'
      if (pending[boundary]) pending.dropped++
      pending[boundary] = frame
    } else pending.dropped++
    return pending
  }

  private open(threadId: string, historyLost: boolean): EarlyThread {
    if (this.threads.size >= this.maxThreads) {
      const evicted = this.threads.keys().next().value!
      this.threads.delete(evicted)
      this.evicted = true
      this.onEvicted(evicted)
      warnLog('Codex early history evicted; attachment without retained history will be refused', {
        threadId: evicted,
      })
    }
    const pending: EarlyThread = { frames: [], dropped: 0, historyLost, nextOrder: 0 }
    this.threads.set(threadId, pending)
    return pending
  }
}

/** Hands the kept frames to the thread's new owner, in their order. */
export function replayEarly(pending: EarlyThread | undefined, sink: ThreadSink): void {
  for (const f of pending?.frames ?? []) sink.onNotification(f.method, f.params, f.emittedAtMs)
  if (pending?.dropped) sink.onGap(pending.dropped)
  // Retain both boundaries: replaying only completion B after a retained
  // start A would leave A apparently running. Original order also preserves
  // an unfinished C that starts after B completes.
  const boundaries = [pending?.started, pending?.completion].filter((f): f is Frame => !!f)
  for (const f of boundaries.sort((a, b) => a.order - b.order)) {
    sink.onNotification(f.method, f.params, f.emittedAtMs)
  }
}
