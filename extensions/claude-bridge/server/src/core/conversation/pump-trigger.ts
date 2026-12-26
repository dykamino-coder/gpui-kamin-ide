// Copy on transcript changes. The directory watcher and the single slow,
// asynchronous reconciliation clock are shared with the transcript readers.
import { watchActivity, type ActivityWatch } from '../utils/file-activity'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.conversation.pump-trigger')

export class PumpTrigger {
  private watch?: ActivityWatch
  private next?: ReturnType<typeof setTimeout>
  private stopped = false

  constructor(
    private readonly dir: string,
    private readonly run: () => number | undefined,
    private readonly hasWork: () => Promise<boolean>,
  ) {}

  start(): void {
    this.watch = watchActivity(
      this.dir,
      () => this.soon(),
      async () => {
        // The clock probes asynchronously. Only a concrete change schedules copy.
        if (await this.hasWork()) this.soon()
      },
    )
    this.fire()
  }

  stop(): void {
    this.stopped = true
    this.watch?.clear()
    if (this.next) clearTimeout(this.next)
    this.next = undefined
  }

  private soon(): void {
    if (!this.stopped && !this.next) this.after(20)
  }

  private after(ms: number): void {
    this.next = setTimeout(() => {
      this.next = undefined
      this.fire()
    }, ms)
    this.next.unref?.()
  }

  private fire(): void {
    if (this.stopped) return
    const again = this.run()
    if (again !== undefined && !this.stopped && !this.next) this.after(again)
  }
}
