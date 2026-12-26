// A workspace restores at most 500 tabs. Budget three overlapping per-tab
// operations (initial draft read, refresh, save), plus 548 UI/global requests.
// History snapshots are events and do not consume invoke slots.
export const MAX_PENDING_INVOKES = 2048
export const INVOKE_DEADLINE_MS = 300_000

// Only the machine's time counts. The owner of the UI says when it waits for a
// person, whatever channel made the call; repeated frames do not extend the time.
export class InvokeDeadline {
  private timer?: ReturnType<typeof setTimeout>
  private started = 0
  private waiting = false
  private ended = false
  constructor(private remaining: number, private readonly expire: () => void) { this.arm() }
  private arm(): void {
    this.started = performance.now()
    this.timer = setTimeout(() => { this.ended = true; this.expire() }, this.remaining)
    ;(this.timer as unknown as { unref?: () => void }).unref?.()
  }
  human(waiting: boolean): void {
    if (this.ended || this.waiting === waiting) return
    this.waiting = waiting
    if (waiting) {
      clearTimeout(this.timer)
      this.remaining = Math.max(0, this.remaining - (performance.now() - this.started))
    } else this.arm()
  }
  dispose(): void { this.ended = true; clearTimeout(this.timer) }
}
