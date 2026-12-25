import type { Turn } from './protocol'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.codex.active-turn')

/** Ended turns still recognised: a late turn/start response, turn/started or
 *  compaction receipt cannot revive one. One turn runs at a time, so a window is enough. */
export const COMPLETED_TURNS_KEPT = 64

/** The turn that runs in a thread, and who waits for its end. */
export class ActiveTurn {
  id: string | null = null
  private readonly completed = new Set<string>()
  private readonly waiting = new Set<() => void>()

  isOver(turnId: string): boolean {
    return this.completed.has(turnId)
  }

  started(turnId: string): void {
    if (!this.isOver(turnId)) this.id = turnId
  }

  /** The response of turn/start; the turn may have begun or ended before it. */
  accepted(turn: Turn): void {
    if (turn.status === 'inProgress' && this.id === null) this.started(turn.id)
  }

  ended(turnId: string): void {
    this.completed.delete(turnId)
    this.completed.add(turnId)
    if (this.completed.size > COMPLETED_TURNS_KEPT) this.completed.delete(this.completed.values().next().value!)
    if (turnId === this.id) this.clear()
  }

  /** No turn runs any more: it ended, or its app-server did. */
  clear(): void {
    this.id = null
    for (const done of this.waiting) done()
    this.waiting.clear()
  }

  /** Resolves once no turn is running (at once when idle); without a limit, as long as it takes. */
  whenIdle(timeoutMs?: number): Promise<void> {
    if (!this.id) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer)
        resolve()
      }
      const late = () => {
        this.waiting.delete(done)
        reject(new Error(`codex turn still running after ${timeoutMs}ms`))
      }
      const timer = timeoutMs === undefined ? undefined : setTimeout(late, timeoutMs)
      this.waiting.add(done)
    })
  }
}
