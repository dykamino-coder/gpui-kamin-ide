// Work a CLI driver does at the CLI's first prompt before any message reaches
// it, such as typing a command of the CLI and waiting for what it causes.
import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'
import { INPUT_HARD_MAX_MS, INPUT_SETTLE_MS } from './input-transaction'
import { sessionInputAllowed } from './session-input-guard'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-preparation')

/** What a preparation is given while it runs (prepareAtFirstPrompt). */
export interface PreparationControl {
  /** Teardown: the session is over, nothing more is written to the PTY. */
  ended: AbortSignal
  /** Ctrl+C: stop waiting and put the CLI's screen back at its prompt; the
   *  input stays held until the preparation settles. */
  cancelled: AbortSignal
  /** Texts of the messages held now, oldest first. */
  held(): string[]
}

/** How a preparation settled. `done`: the held messages and keys follow.
 *  `again`: the work did not finish (Ctrl+C); the held messages follow only
 *  after it runs once more, and it waits for the next message if none is held.
 *  `drop`: the CLI is not back at a prompt that takes a message; what it held
 *  is dropped, never typed into an unknown screen. */
export type PreparationOutcome = 'done' | 'again' | 'drop'

/** A driver's work at the CLI's first prompt (prepareAtFirstPrompt). */
export type Preparation = (control: PreparationControl) => Promise<PreparationOutcome>

/** A driver's preparation until it starts, and again after Ctrl+C cut it short:
 *  then it waits for the next input instead of the next prompt, so that the key
 *  does not restart it at once. */
export class PreparationSlot {
  private waiting: Preparation | null = null
  private waitsForInput = false

  constructor(
    private readonly session: PtySession,
    private readonly host: {
      messages(): string[]
      keysHeld(): boolean
      finished(outcome: Exclude<PreparationOutcome, 'again'>): void
      /** Cut short: it runs once more when there is input for it. */
      again(): void
    },
  ) {}

  /** The first input must not pass it. */
  get pending(): boolean {
    return !!this.waiting
  }

  /** Keys typed now are the input it waits for. */
  get holdsKeys(): boolean {
    return this.pending && this.waitsForInput
  }

  set(preparation: Preparation | null): void {
    this.waiting = preparation
    this.waitsForInput = false
  }

  /** Starts it if it has something to run for. `started` gets the run first. */
  start(started: (run: PreparationRun) => void): void {
    const { waiting: preparation, session, host } = this
    if (!preparation || session.state !== 'running') return
    if (this.waitsForInput && !host.messages().length && !host.keysHeld()) return
    this.set(null)
    const run = new PreparationRun(session, (outcome) => {
      if (outcome !== 'again') return host.finished(outcome)
      this.waiting = preparation
      this.waitsForInput = true
      host.again()
    })
    started(run)
    run.start(preparation, () => host.messages())
  }
}

/** A preparation while it holds the session's input. */
export class PreparationRun {
  /** Called once when the prompt is the person's. */
  onPrepared?: () => void
  private readonly ended = new AbortController()
  private readonly cancelled = new AbortController()
  private settled = false
  private over = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly session: PtySession,
    private readonly finished: (outcome: PreparationOutcome) => void,
  ) {}

  start(preparation: Preparation, held: () => string[]): void {
    const control = { ended: this.ended.signal, cancelled: this.cancelled.signal, held }
    void preparation(control)
      .catch((): PreparationOutcome => 'drop')
      .then((outcome) => this.settle(outcome))
  }

  /** Ctrl+C. True while the driver has the CLI's screen: it puts the prompt back
   *  first, and the key must not land in a screen of its own. */
  interrupt(): boolean {
    if (!this.settled) this.cancelled.abort()
    return !this.settled
  }

  /** Stops holding the input. */
  cancel(): void {
    this.over = true
    if (this.timer) clearTimeout(this.timer)
  }

  /** The session is over. */
  end(): void {
    this.ended.abort()
    this.cancel()
  }

  private settle(outcome: PreparationOutcome): void {
    this.settled = true
    if (this.over) return
    if (outcome !== 'done') return this.finish(outcome)
    // The prompt the driver came back to may still be settling. What is held
    // waits until the driver's own guard agrees, or the first message would be
    // refused and the keys typed into a panel.
    const deadline = Date.now() + INPUT_HARD_MAX_MS
    const release = () => {
      if (this.session.state !== 'running' || sessionInputAllowed(this.session)) this.finish('done')
      else if (Date.now() >= deadline) this.finish('drop')
      else this.timer = setTimeout(release, INPUT_SETTLE_MS)
    }
    release()
  }

  private finish(outcome: PreparationOutcome): void {
    this.cancel()
    this.finished(outcome)
    const { session, cancelled } = this
    if (outcome === 'done' && !cancelled.signal.aborted && session.state === 'running' && sessionInputAllowed(session))
      this.onPrepared?.()
  }
}
