// When an app-server closes by itself: a while after its last thread left, or
// sooner once a newer app-server took its place.
import type { RetireReason } from './codex-host-contracts'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.codex.codex-host')

export class HostLifetime {
  private timer: NodeJS.Timeout | undefined
  private graceMs: number | undefined
  /** Why it was replaced; undefined while it serves new threads. */
  replacedBecause: RetireReason | undefined

  constructor(
    private readonly idleCloseMs: number | undefined,
    private readonly close: () => Promise<void>,
  ) {}

  /** A newer app-server serves new threads. */
  get replaced(): boolean {
    return this.graceMs !== undefined
  }

  retire(graceMs: number, reason: RetireReason): void {
    this.graceMs = graceMs
    this.replacedBecause = reason
  }

  inUse(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  unused(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.close(), this.graceMs ?? this.idleCloseMs ?? 5 * 60_000)
    this.timer.unref?.()
  }
}
