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
  /** Frames sent and not yet drawn by every counted view. */
  private pending: Array<{ mark: number; total: number }> = []
  /** Last mark each counted view has drawn. */
  private views = new Map<V, number>()
  private reported = 0

  constructor(private readonly report: (total: number) => void) {}

  /** A stamped frame (server count `total` at its end) goes to the views. */
  sent(total: number): number {
    const mark = ++this.nextMark
    this.pending.push({ mark, total })
    this.settle()
    return mark
  }

  /** `view` has drawn every frame up to `mark`. */
  drawn(view: V, mark: unknown): void {
    if (typeof mark !== 'number' || !Number.isSafeInteger(mark) || mark < 0 || mark > this.nextMark) return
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
    this.pending = []
    this.reported = 0
  }

  private settle(): void {
    let floor = this.nextMark
    for (const mark of this.views.values()) if (mark < floor) floor = mark
    let total: number | undefined
    while (this.pending.length && this.pending[0]!.mark <= floor) total = this.pending.shift()!.total
    if (total === undefined) return
    // A count below the last report started again (a restarted CLI): report it now.
    if (total >= this.reported && total - this.reported < DRAWN_REPORT_STEP) return
    this.reported = total
    this.report(total)
  }
}
