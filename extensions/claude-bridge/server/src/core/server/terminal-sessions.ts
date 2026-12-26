import { eventBus } from '../events/bus'

/** Terminal owners remain counted until their processes exit. */
export class TerminalSessions extends Set<() => Promise<void>> {
  generation = 0

  broadcast(): void {
    eventBus.emit('terminal:sessions', { count: this.size })
  }

  async shutdown(): Promise<void> {
    this.generation++
    const ends = [...this].map((shutdown) => shutdown())
    this.clear()
    await Promise.all(ends)
  }
}
