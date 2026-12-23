import type { ProgramStatus } from './program-status'

/** Background agents and shells keep the terminal's status at `working` after
 * the turn that started them. The mod's own report clears it; on a stalled host
 * that last `working` can arrive after the report. */
const LEFTOVER_MS = 1000

/** Pairs the terminal's turn status with the mod's turn that was active when it
 * began, so a delayed ending cannot release a newer turn. */
export class TurnPairing {
  private working: string | null = null
  private done: string | null = null
  private endedOpenAt = 0

  /** The terminal has not reported this turn as over. */
  open(turnId: string | null): boolean {
    return turnId !== null && turnId !== this.done
  }

  /** The mod moved to another turn, or to none, while the terminal said `osc`. */
  turn(turnId: string | null, osc: ProgramStatus | undefined): void {
    if (osc !== 'working') return
    this.working ??= turnId
    if (turnId === null) this.endedOpenAt = Date.now()
  }

  /** A `working` that belongs to what the ended turn left in the background. */
  leftover(state: ProgramStatus, turnId: string | null, osc: ProgramStatus | undefined): boolean {
    return state === 'working' && turnId === null && osc === 'idle' && Date.now() - this.endedOpenAt < LEFTOVER_MS
  }

  status(state: ProgramStatus, turnId: string | null): void {
    if (state === 'working' && this.working === null) {
      this.working = turnId
      this.done = null
    } else if ((state === 'done' || state === 'error') && this.working !== null) {
      this.done = this.working
      this.working = null
    } else if (state === 'idle' || state === 'clear') {
      this.working = null
      if (state === 'clear') this.done = null
    }
  }

  reset(): void {
    this.working = null
    this.done = null
  }
}
