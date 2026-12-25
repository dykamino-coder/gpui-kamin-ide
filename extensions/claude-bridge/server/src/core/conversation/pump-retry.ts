const RETRY_MIN_MS = 1_000
const RETRY_MAX_MS = 30_000

/** When a failing copy is tried again: with growing delay. */
export class CopyRetry {
  private fault: { since: number; delay: number; nextAt: number } | null = null

  constructor(private readonly now: () => number) {}

  /** True while copies fail and are being retried. */
  get active(): boolean {
    return this.fault !== null
  }

  /** How long to wait before the next try; 0: none. */
  get wait(): number {
    return this.fault ? Math.max(0, this.fault.nextAt - this.now()) : 0
  }

  /** A try failed: when to try again. */
  failed(): number {
    const now = this.now()
    const delay = this.fault ? Math.min(this.fault.delay * 2, RETRY_MAX_MS) : RETRY_MIN_MS
    this.fault = { since: this.fault?.since ?? now, delay, nextAt: now + delay }
    return delay
  }

  /** A try succeeded: how long the copies had failed, if they had. */
  recovered(): number | undefined {
    const failedFor = this.fault ? this.now() - this.fault.since : undefined
    this.fault = null
    return failedFor
  }
}
