// The one reconnect policy of every Bridge client: a fast first retry, then
// jittered exponential backoff (reconnectDelay) whose attempt count resets only
// after a connection has stayed up STABLE_RESET_MS, so a link that opens and
// drops at once keeps backing off.
import type { RetryPlan } from './link-host.js'
import { reconnectDelay, STABLE_RESET_MS } from './policy.js'

export class ReconnectSchedule {
  /** Attempts since the connection last proved stable. */
  attempt = 0
  /** The pending retry, if any. */
  timer: ReturnType<typeof setTimeout> | null = null
  private stability: ReturnType<typeof setTimeout> | null = null

  /** `random`: the jitter source in [0, 1); tests pin it. */
  constructor(private readonly random: () => number = () => Math.random()) {}

  /** Plan the next attempt, tell `announce` (before the timer starts) and run
   *  `due` when it is due, within `max`. Null, and nothing changes, while one is pending. */
  schedule(due: () => void, announce?: (plan: RetryPlan) => void, max?: number): RetryPlan | null {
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

  cancel(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** The connection is up: reset the backoff once it has stayed up STABLE_RESET_MS. */
  armStability(): void {
    this.clearStability()
    this.stability = setTimeout(() => {
      this.stability = null
      this.attempt = 0
    }, STABLE_RESET_MS)
  }

  /** Dropped before proving stable: keep the escalating backoff. */
  clearStability(): void {
    if (this.stability) clearTimeout(this.stability)
    this.stability = null
  }

  /** Start over (an explicit user action, a page shown again). */
  reset(): void {
    this.cancel()
    this.clearStability()
    this.attempt = 0
  }
}
