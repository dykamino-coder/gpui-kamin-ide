// The host's thread belongs to every chat. What pages are sent at their
// connection goes out in slices of that thread: when a slice is spent, the rest
// waits for a later turn of the event loop, behind the timers and sockets that
// became ready meanwhile. The transport answers in microtasks, so a queue that
// goes on at each answer would never give the thread back by itself.

/** The thread's time for one slice, all pages together. */
export const SLICE_MS = 8

type Run = () => void

export class SendSlices {
  private until: number | undefined
  private waiting = new Set<Run>()

  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly nextTurn: (run: Run) => void = run => { setImmediate(run) },
  ) {}

  /** Whether the caller may send one more message now; if not, `again` is
   *  called in a later turn. */
  take(again: Run): boolean {
    if (this.until === undefined) {
      this.until = this.now() + SLICE_MS
      this.nextTurn(() => this.turn())
    }
    if (this.now() < this.until) return true
    this.waiting.add(again)
    return false
  }

  private turn(): void {
    this.until = undefined
    const queued = [...this.waiting]
    this.waiting.clear()
    // A page this slice did not reach comes first in the next one.
    const unreached: Run[] = []
    for (const run of queued) {
      if (this.spent()) unreached.push(run)
      else run()
    }
    if (unreached.length) this.waiting = new Set([...unreached, ...this.waiting])
  }

  private spent(): boolean {
    return this.until !== undefined && this.now() >= this.until
  }
}

/** One for the process: several pages that connect at once share a slice. */
export const sendSlices = new SendSlices()