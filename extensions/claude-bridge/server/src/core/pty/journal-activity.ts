import path from 'node:path'
import { watchActivity, type ActivityWatch } from '../utils/file-activity'
import { registeredTimers } from '../utils/registered-timers'
const timers = registeredTimers('journal.activity')

/** Serialize asynchronous journal observation; a signal during a read is owed.
 * Deadlines exist only while a command owns a bounded wait. */
export class JournalActivity {
  private stopped = false
  private reading = false
  private owed = false
  private timer?: ReturnType<typeof setTimeout>
  private readonly watches: ActivityWatch[] = []

  constructor(
    private readonly read: () => Promise<number | undefined>,
    private readonly failed: () => void = () => {},
  ) {}

  watch(file: string, changed: () => void = () => {}): () => void {
    const name = path.basename(file)
    const watch = watchActivity(
      path.dirname(file),
      (entry) => {
        if (entry && entry !== name) return
        changed()
        void this.signal()
      },
      () => this.signal(),
    )
    this.watches.push(watch)
    return () => {
      watch.clear()
      const index = this.watches.indexOf(watch)
      if (index >= 0) this.watches.splice(index, 1)
    }
  }

  async signal(): Promise<void> {
    if (this.stopped) return
    this.owed = true
    if (this.reading) return
    this.reading = true
    try {
      do {
        this.owed = false
        timers.clearTimeout(this.timer)
        this.timer = undefined
        const deadline = await this.read()
        if (!this.stopped && deadline !== undefined)
          this.timer = timers
            .setTimeout(
              () => {
                void this.signal()
              },
              Math.max(1, deadline - Date.now()),
            )
            .unref()
      } while (this.owed && !this.stopped)
    } catch {
      if (!this.stopped) this.failed()
    } finally {
      this.reading = false
    }
  }

  close(): void {
    this.stopped = true
    timers.clearTimeout(this.timer)
    this.timer = undefined
    for (const watch of this.watches.splice(0)) watch.clear()
  }
}
