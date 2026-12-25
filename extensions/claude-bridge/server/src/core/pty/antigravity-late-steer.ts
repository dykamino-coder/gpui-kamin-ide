import type { InputSurface } from './terminal-input-screen'
import { showsPaste } from './session-paste'
import { isTerminalResponseInput } from './typed-keys'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.antigravity-late-steer')

/** agy's key that sends the composer's text into the running turn. */
export const AGY_STEER_KEY = '\x1bm'
const SETTLE_MS = 150

interface Screen {
  current: InputSurface
  pasteRow: string | undefined
  subscribe(listener: () => void): () => void
}

/** A turn can end between Bridge's decision to steer and the key itself: its
 *  Stop hook arrives later than the turn is over. The key then met no turn and
 *  the message stayed in the composer, where the next delivery wiped it. When
 *  the turn has ended by itself and the composer still holds that very text,
 *  Enter sends it as the next turn. The text is known from what Bridge pasted:
 *  the screen of a loaded host can still show an older one at the key. */
export class LateSteer {
  /** What Bridge pasted last. */
  private pasted?: string
  /** The steer key followed: the pasted text and the composer's row at the key. */
  private steered?: { body?: string; row?: string }
  private ended = false
  private timer?: ReturnType<typeof setTimeout>
  private readonly unsubscribe: () => void

  constructor(
    private readonly screen: Screen,
    private readonly write: (keys: string) => void,
  ) {
    this.unsubscribe = screen.subscribe(() => this.check())
  }

  /** What sends the text that stands in the composer now: a turn known to be
   *  over cannot take it, and what agy does with the steer key then is not known. */
  readonly key = (): string => (this.ended ? '\r' : AGY_STEER_KEY)

  /** Every write to the CLI. Any other key than the steer's means the composer is no longer as the steer left it. */
  input(data: string): void {
    if (data.startsWith('\x1b]') || isTerminalResponseInput(data)) return
    this.steered = data === AGY_STEER_KEY ? { body: this.pasted, row: this.shown() } : undefined
    this.pasted = data.startsWith('\x1b[200~') ? data.slice(6, -6) : undefined
    this.check()
  }

  /** A turn started, or ended by itself. A turn the person stopped reports neither. */
  turn(running: boolean): void {
    this.ended = !running
    if (running) this.steered = undefined
    this.check()
  }

  /** The steered text still stands in the composer: takes it out, so its sender
   *  can have it back before the next delivery wipes it. Undefined while the
   *  screen does not show the composer, and when Enter is about to send it. */
  takeBack(): boolean | undefined {
    if (!this.steered) return false
    if (this.shown() === undefined || this.left()) return undefined
    if (!this.stands()) return false
    this.write('\x15')
    return true
  }

  dispose(): void {
    clearTimeout(this.timer)
    this.unsubscribe()
  }

  private shown(): string | undefined {
    const { kind, complete, draft } = this.screen.current
    // A paste can hide the footer: then only the editor's own row is known.
    return complete ? (kind === 'panel' ? undefined : draft) : this.screen.pasteRow
  }

  /** The composer holds the steered text. */
  private stands(): boolean {
    const row = this.shown()
    if (!row || !this.steered) return false
    const { body } = this.steered
    return row === this.steered.row || (body !== undefined && showsPaste(row, body))
  }

  private left(): boolean {
    return this.ended && this.screen.current.kind !== 'busy' && this.stands()
  }

  /** The composer of an accepted steer empties a moment later: look again once the screen rests. */
  private check(): void {
    clearTimeout(this.timer)
    if (!this.left()) return
    this.timer = setTimeout(() => {
      if (!this.left()) return
      this.steered = undefined
      this.write('\r')
    }, SETTLE_MS)
  }
}
