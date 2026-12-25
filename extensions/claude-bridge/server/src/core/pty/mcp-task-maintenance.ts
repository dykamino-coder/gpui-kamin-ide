// Repairs of the store's auxiliary files, retried until they succeed. They
// never run in the request queue: a stuck repair for one owner cannot hold
// another owner's reads hostage.
import { errorLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'

const { setTimeout, clearTimeout } = registeredTimers('core.pty.mcp-task-maintenance')

const FIRST_PAUSE_MS = 100
/** A disk that stays full or read-only is asked once a minute, not ten times a second. */
const LONGEST_PAUSE_MS = 60_000

interface Repair {
  work: () => Promise<void>
  /** Before the next attempt; doubled by every failure. */
  pause: number
  /** On the monotonic clock: a changed system time neither hurries nor stops a repair. */
  due: number
}

export class TaskMaintenance {
  private repairs = new Map<string, Repair>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private wakeAt = Infinity
  private running = false
  /** A later repair under the same key replaces the earlier one. */
  schedule(key: string, work: () => Promise<void>): void {
    const due = performance.now() + FIRST_PAUSE_MS
    this.repairs.set(key, { work, pause: FIRST_PAUSE_MS, due })
    // A new repair does not wait for those that keep failing.
    if (!this.running && due < this.wakeAt) this.wake(due)
  }
  private wake(at: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.wakeAt = at
    this.timer = setTimeout(() => void this.run(), Math.max(0, at - performance.now()))
    this.timer.unref()
  }
  private async run(): Promise<void> {
    this.running = true
    for (const [key, repair] of this.repairs) {
      if (repair.due > performance.now()) continue
      try {
        await repair.work()
        if (this.repairs.get(key) === repair) this.repairs.delete(key)
      } catch (error) {
        repair.pause = Math.min(repair.pause * 2, LONGEST_PAUSE_MS)
        repair.due = performance.now() + repair.pause
        errorLog('Task metadata maintenance failed; will retry', { key, retryMs: repair.pause, error: String(error) })
      }
    }
    this.running = false
    this.wakeAt = Infinity
    let next = Infinity
    for (const { due } of this.repairs.values()) next = Math.min(next, due)
    if (next < Infinity) this.wake(next)
  }
}
