// The history transition each view (a tab) is in, and how it ended.
//
// Opening an archived segment is a one-way request that a page answers later;
// going back to the current segment asks for the live replay again. One record
// per key names the transition (its id and target) and its state: loading, or
// failed with a reason, so a view can show why and offer the same transition
// again. A page settles only the load of its own range: a late page of another
// transition is not its answer.
import { matchesRange, type HistoryRange } from './history-range.js'

export interface RangeTransition<T> {
  id: number
  target: T
  status: 'loading' | 'failed'
  reason?: string
  previous?: HistoryRange | undefined
}

export class RangeTransitions<T> {
  private all: ReadonlyMap<string, RangeTransition<T>> = new Map()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private nextId = 0

  /** `onChange`: every change, as a new map. `rangeOf`: the archived range a
   *  target loads (none for the current segment). */
  constructor(
    private readonly onChange: (all: ReadonlyMap<string, RangeTransition<T>>) => void,
    private readonly rangeOf: (target: T) => HistoryRange | undefined,
  ) {}

  get(key: string): RangeTransition<T> | undefined {
    return this.all.get(key)
  }

  /** Start a transition; `onExpire` runs if it is still the key's transition after `ms`. */
  begin(key: string, target: T, ms: number, onExpire: (transition: RangeTransition<T>) => void, previous?: HistoryRange): RangeTransition<T> {
    this.stopTimer(key)
    const transition: RangeTransition<T> = { id: ++this.nextId, target, status: 'loading', previous }
    this.put(key, transition)
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key)
        if (this.all.get(key)?.id === transition.id) onExpire(transition)
      }, ms),
    )
    return transition
  }

  /** The transition failed: keep the target so it can be retried. */
  fail(key: string, target: T, reason: string): void {
    this.stopTimer(key)
    this.put(key, { id: ++this.nextId, target, status: 'failed', reason })
  }

  /** The transition reached its target. With `fromTs`, only a pending load of
   *  that range is settled. */
  settle(key: string, fromTs?: string, toTs?: string): boolean {
    const transition = this.all.get(key)
    if (!transition) return false
    if (fromTs !== undefined) {
      const range = transition.status === 'loading' ? this.rangeOf(transition.target) : undefined
      if (!range || !matchesRange(range, toTs === undefined ? { fromTs } : { fromTs, toTs })) return false
    }
    this.stopTimer(key)
    this.put(key, undefined)
    return true
  }

  private put(key: string, transition: RangeTransition<T> | undefined): void {
    const next = new Map(this.all)
    if (transition) next.set(key, transition)
    else next.delete(key)
    this.all = next
    this.onChange(next)
  }

  private stopTimer(key: string): void {
    const timer = this.timers.get(key)
    if (timer !== undefined) clearTimeout(timer)
    this.timers.delete(key)
  }
}
