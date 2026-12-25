// Repairs of the store's auxiliary files, retried until they succeed. They
// never run in the request queue: a stuck repair for one owner cannot hold
// another owner's reads hostage.
import { errorLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'

const { setTimeout } = registeredTimers('core.pty.mcp-task-maintenance')

export class TaskMaintenance {
  private repairs = new Map<string, () => Promise<void>>()
  private scheduled = false
  /** A later repair under the same key replaces the earlier one. */
  schedule(key: string, work: () => Promise<void>): void {
    this.repairs.set(key, work)
    if (this.scheduled) return
    this.scheduled = true
    const timer = setTimeout(async () => {
      await this.run()
    }, 100)
    timer.unref()
  }
  private async run(): Promise<void> {
    for (const [key, work] of this.repairs) {
      try {
        await work()
        if (this.repairs.get(key) === work) this.repairs.delete(key)
      } catch (error) {
        errorLog('Task metadata maintenance failed; will retry', { key, error: String(error) })
      }
    }
    this.scheduled = false
    const next = this.repairs.entries().next().value
    if (next) this.schedule(next[0], next[1])
  }
}
