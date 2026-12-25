// One interruption of what the CLI is doing, shared by Stop and by "Interrupt
// and send" on a waiting message. The mod ends a turn it can name. Work without
// a turn id (a `/compact`, a shell line), and a turn that outlives the mod's
// abort, take the terminal's Ctrl+C.
//
// A second Ctrl+C at an idle prompt closes the CLI (2.1.354, live), so an
// attempt writes the key once however often the user presses, and the next
// attempt starts only after this one is known to have failed.
import { INTERRUPTING } from './submission-cut-in'
import { registeredTimers } from '../utils/registered-timers'

const { setTimeout, clearTimeout } = registeredTimers('core.pty.turn-interrupt')

/** A turn the mod was asked to end gets this long before the terminal's key. */
export const ABORT_GRACE_MS = 3000
/** Work that outlives the key this long is reported as not interrupted. */
export const KEY_SETTLE_MS = 5000
/** A repeated Stop this soon after the work ended belongs to the same stop. */
export const REPEAT_MS = 2000

export const NOT_INTERRUPTED =
  'Could not interrupt: the CLI still reports work. Try again, stop it in the terminal, or cancel this message.'

export interface InterruptTarget {
  /** The CLI does something an interrupt can end. */
  working(): boolean
  /** The main turn's id, null for work outside a turn; undefined when nobody reports turns. */
  turn(): string | null | undefined
  /** Asks the mod to end the turn; `refused` when it could not. False: no mod to ask. */
  abort(turnId: string, refused: () => void): boolean
  /** The terminal's Ctrl+C, as the user's own. */
  key(): void
  /** The attempt moved on: rows that show it are published again. */
  changed(): void
  /** The work ended after the key, not by the mod's abort. */
  keyed(): void
}

export class TurnInterrupt {
  private phase: 'none' | 'abort' | 'key' | 'failed' = 'none'
  private turn: string | null | undefined
  private timer?: ReturnType<typeof setTimeout>
  private endedAt = 0

  constructor(private readonly target: InterruptTarget) {}

  /** Starts an attempt or joins the one under way. False: nothing to interrupt. */
  request(): boolean {
    this.settle()
    if (!this.target.working()) return false
    if (this.phase === 'abort' || this.phase === 'key') return true
    this.turn = this.target.turn()
    this.phase = 'abort'
    if (this.turn && this.target.abort(this.turn, () => this.press())) this.after(ABORT_GRACE_MS, () => this.press())
    else this.press()
    return true
  }

  /** What a waiting message shows about the attempt. */
  note(): string | undefined {
    this.settle()
    if (this.phase === 'none') return undefined
    return this.phase === 'failed' ? NOT_INTERRUPTED : INTERRUPTING
  }

  /** The work the attempt is for still runs. */
  pending(): boolean {
    return this.note() !== undefined
  }

  /** The work this attempt was for has just ended: one more press is no new stop. */
  justEnded(): boolean {
    this.settle()
    return this.phase === 'none' && Date.now() - this.endedAt < REPEAT_MS
  }

  /** Ends the attempt once its work is over. */
  settle(): void {
    if (this.phase === 'none' || this.current()) return
    const keyed = this.phase !== 'abort'
    this.close()
    this.endedAt = Date.now()
    if (keyed) this.target.keyed()
  }

  close(): void {
    clearTimeout(this.timer)
    this.phase = 'none'
  }

  /** The same work still runs: a later turn is not the one the user stopped. */
  private current(): boolean {
    if (!this.target.working()) return false
    const now = this.target.turn()
    return now === undefined || this.turn === undefined || now === this.turn
  }

  private press(): void {
    this.settle()
    if (this.phase !== 'abort') return
    this.phase = 'key'
    this.after(KEY_SETTLE_MS, () => {
      this.settle()
      if (this.phase === 'key') this.phase = 'failed'
      this.target.changed()
    })
    this.target.key()
  }

  private after(ms: number, run: () => void): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(run, ms)
    this.timer.unref?.()
  }
}
