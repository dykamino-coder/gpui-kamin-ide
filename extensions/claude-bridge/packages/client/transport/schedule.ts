// The one reconnect policy of every Bridge client: a fast first retry, then
// jittered exponential backoff (reconnectDelay) whose attempt count resets only
// after a connection has stayed up STABLE_RESET_MS. The pause grows to the full
// cap only while the server itself ends what it opened; a network that drops
// every few seconds stays at the short one.
import type { RetryPlan } from './link-host.js'
import { CUT_CLOSE_CODE, CUT_EARLY_MAX, RECONNECT_MAX_MS, reconnectDelay, STABLE_RESET_MS, UNREACHED_MAX_MS, USED_AFTER_MS } from './policy.js'

export class ReconnectSchedule {
  /** Attempts since the connection last proved stable. */
  attempt = 0
  /** The pending retry, if any. */
  timer: ReturnType<typeof setTimeout> | null = null
  private stability: ReturnType<typeof setTimeout> | null = null
  /** Whether the last attempt opened a connection (who never says so gets the
   *  full cap), and since when that is up. */
  private reached = true
  private upSince = Infinity
  /** The network took the last connection, not the server. */
  private cut = false
  private cutEarly = 0
  /** The server is there and answers other requests: what does not open is refused, not unreached. */
  refused = false

  /** `random`: the jitter source in [0, 1); tests pin it. */
  constructor(private readonly random: () => number = () => Math.random()) {}

  /** A new attempt starts. */
  dialing(): void {
    this.reached = this.cut = false
    this.upSince = Infinity
  }

  /** Its connection has opened. */
  opened(): void {
    this.reached = true
  }

  /** The connection has ended, with the close code if it is known. */
  lost(code: number = CUT_CLOSE_CODE): void {
    const silently = this.reached && code === CUT_CLOSE_CODE
    this.cutEarly = silently && Date.now() - this.upSince < USED_AFTER_MS ? this.cutEarly + 1 : 0
    this.cut = silently && this.cutEarly <= CUT_EARLY_MAX
    this.clearStability()
  }

  /** Plan the next attempt, tell `announce` (before the timer starts) and run
   *  `due` when it is due, within `max`. Null, and nothing changes, while one is pending. */
  schedule(due: () => void, announce?: (plan: RetryPlan) => void, max = this.cap()): RetryPlan | null {
    if (this.timer) return null
    const delay = reconnectDelay(this.attempt, this.random, max)
    this.attempt++
    const plan = { delay, attempt: this.attempt, at: Date.now() + delay }
    announce?.(plan)
    this.timer = setTimeout(() => {
      this.timer = null
      due()
    }, delay)
    return plan
  }

  private cap(): number {
    return (this.reached ? !this.cut : this.refused) ? RECONNECT_MAX_MS : UNREACHED_MAX_MS
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** The connection is up: reset the backoff once it has stayed up STABLE_RESET_MS. */
  armStability(): void {
    this.clearStability()
    this.upSince = Date.now()
    this.stability = setTimeout(() => {
      this.stability = null
      this.attempt = 0
      this.cutEarly = 0
    }, STABLE_RESET_MS)
  }

  /** Dropped before proving stable: keep the escalating backoff. */
  clearStability(): void {
    this.upSince = Infinity
    if (this.stability) clearTimeout(this.stability)
    this.stability = null
  }

  /** Start over (an explicit user action, a page shown again). */
  reset(): void {
    this.cancel()
    this.clearStability()
    this.attempt = 0
    this.cutEarly = 0
    this.cut = false
  }
}
