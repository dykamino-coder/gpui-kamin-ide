// Console flow control between the server and the views of one chat.
//
// The server stamps each console frame with the running count of characters
// it sent on this connection and holds the CLI while too much of it is not
// drawn (server/src/core/server/terminal-output-flow.ts, the same flow as the
// admin console). Several views can draw one tab's console — the KaminIDE
// console panel, browser workspace pages — so each frame goes to the views
// under a mark of its own, each view reports the last mark its terminal has
// parsed, and the server hears the count of what the slowest view has drawn.
// A view counts from its first report until it goes away, is hidden (hidden
// views are sent nothing) or withdraws its console.

/** Characters between two reports; well under the level at which the server
 *  lets a paused CLI run again (the browser admin console uses the same step). */
export const DRAWN_REPORT_STEP = 32 * 1024

export class TerminalDrawnRelay<V> {
  private nextMark = 0
  // Marks are consecutive. Store only counts, with nextMark at the tail.
  private pending: number[] = []
  private settled = 0
  private lastReset = 0
  /** Last mark each counted view has drawn. */
  private views = new Map<V, number>()
  private reported = 0

  constructor(private readonly report: (total: number) => void) {}

  /** A stamped frame (server count `total` at its end) goes to the views. */
  sent(total: number): number {
    const mark = ++this.nextMark
    if (this.views.size) this.pending.push(total)
    else {
      this.settled = mark
      this.reportProgress(total)
    }
    return mark
  }

  /** `view` has drawn every frame up to `mark`. */
  drawn(view: V, mark: unknown): void {
    if (typeof mark !== 'number' || !Number.isSafeInteger(mark) || mark < 0 || mark > this.nextMark) return
    if (mark !== 0 && mark <= this.lastReset) return
    const previous = this.views.get(view)
    if (previous !== undefined && mark <= previous) return
    this.views.set(view, mark)
    this.settle()
  }

  /** `view` no longer draws this console. */
  forget(view: V): void {
    if (this.views.delete(view)) this.settle()
  }

  /** A new connection: the server counts from zero again. Marks keep growing,
   *  so a view's report about an earlier connection's frame settles nothing. */
  reset(): void {
    this.lastReset = this.settled = this.nextMark
    this.pending = []
    this.reported = 0
  }

  private settle(): void {
    let floor = this.nextMark
    for (const mark of this.views.values()) if (mark < floor) floor = mark
    if (floor <= this.settled) return
    const consumed = this.pending.length - (this.nextMark - floor)
    const total = this.pending[consumed - 1]!
    this.settled = floor
    // Compact in batches so single-frame acknowledgements stay amortized O(1).
    if (floor === this.nextMark) this.pending.length = 0
    else if (consumed >= 1024 && consumed * 2 >= this.pending.length)
      this.pending = this.pending.slice(consumed)
    this.reportProgress(total)
  }

  private reportProgress(total: number): void {
    // A count below the last report started again (a restarted CLI): report it now.
    if (total >= this.reported && total - this.reported < DRAWN_REPORT_STEP) return
    this.reported = total
    this.report(total)
  }
}
