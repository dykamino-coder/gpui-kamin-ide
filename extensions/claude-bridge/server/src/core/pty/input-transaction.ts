// One text on its way into the CLI's composer: the composer is emptied, the text
// pasted and Enter pressed. Nothing else is typed until it ends, and before each
// write the CLI's screen must still allow it.
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import { warnLog } from '../logging'
import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'
import type { PrepareSubmission } from './cli-submission-state'
import type { MaintenanceJob } from './input-maintenance'
import { sessionInputAllowed, type SessionInputContext, type SubmitKey } from './session-input-guard'
import { waitForPaste } from './session-paste'
import type { InputSurface } from './terminal-input-screen'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.input-transaction')

export const INPUT_SETTLE_MS = 50
export const INPUT_HARD_MAX_MS = 2000
/** Another Ctrl+U in the same tick can empty the composer before the CLI has
 *  taken the Enter. */
const POST_ENTER_SETTLE_MS = 80

/** How long the composer may take to show a pasted text, with the pictures the CLI reads first. */
const SHOWN_MAX_MS = 10_000
export const NOT_SHOWN = 'Not sent: the CLI did not show the message in its composer in time.'

/** True once Enter reached the CLI, false when the text was dropped before that
 *  (Ctrl+C, a failed preparation, teardown). */
export type SubmissionWritten = (sent: boolean, boundary?: InputSurface) => void

export interface InputSubmission {
  text: string
  written?: SubmissionWritten
  prepare?: PrepareSubmission
  /** The CLI has not shown the pasted text for a while; the wait goes on, or with `whenShown` ends. */
  unseen?: () => void
  /** Tells when the CLI's composer holds the text. Without it the terminal's output is all there is. */
  whenShown?: (seen: () => void) => () => void
  /** A driver's native immediate-submit key; normal messages use Enter. */
  submitKey?: SubmitKey
  /** Rechecks the driver's screen immediately before each write. */
  guard?: () => boolean
  /** Bridge's own command instead of a message of the person. */
  maintenance?: MaintenanceJob
}

const MAX_PREPARED_BYTES = 131_072

/** The submission with its text as it goes to the CLI; null when that is too
 *  long to be pasted or could not be built. */
export function preparedSubmission(submission: InputSubmission): InputSubmission | null {
  let prepared: ReturnType<NonNullable<InputSubmission['prepare']>> | undefined
  try {
    prepared = submission.prepare?.()
  } catch (error) {
    warnLog('A message could not be prepared', { error: String(error) })
    return null
  }
  if (!prepared) return submission
  const { written } = submission
  const { accepted, released } = prepared
  if (Buffer.byteLength(prepared.text) > MAX_PREPARED_BYTES) {
    released?.()
    return null
  }
  return {
    ...submission,
    text: prepared.text,
    written: (sent, ...boundary) => {
      // The sender hears of its message even when the bookkeeping fails.
      try {
        if (sent) accepted()
        else released?.()
      } catch (error) {
        warnLog('A sent message was not recorded', { error: String(error) })
      }
      written?.(sent, ...boundary)
    },
  }
}

interface TransactionHost {
  surface(): InputSurface | undefined
  /** Enter was written. */
  entered(transaction: InputTransaction): void
  finished(transaction: InputTransaction, submitted: boolean): void
}

export class InputTransaction implements SessionInputContext {
  /** The composer was emptied for this text: it alone may finish it. */
  ownsComposer = false
  readonly submitKey?: SubmitKey
  readonly maintenance?: MaintenanceJob
  private entered = false
  private over = false
  private written?: SubmissionWritten
  private timer: ReturnType<typeof setTimeout> | null = null
  private cancelPaste?: () => void
  /** The screen before the first write. Emptying or pasting can already paint
   *  a completion of the CLI. */
  private readonly boundary?: InputSurface
  /** Set where a message must never answer a picker that took the focus after
   *  it was admitted. A slash command may open its own completion. */
  private readonly observe?: () => InputSurface | undefined

  constructor(
    private readonly session: PtySession,
    private readonly submission: InputSubmission,
    private readonly host: TransactionHost,
  ) {
    this.submitKey = submission.submitKey
    this.maintenance = submission.maintenance
    this.written = submission.written
    const surface = host.surface()
    this.boundary = surface && { ...surface }
    if (capabilitiesOf(session.engine)?.guardPickerFocus && surface && !TERMINAL_COMMAND.test(submission.text))
      this.observe = () => host.surface()
  }

  start(): void {
    if (!this.allowed()) return this.finish(false)
    // Admission covers all three writes: Ctrl+U itself can redraw an incomplete
    // composer, which must not revoke it.
    this.ownsComposer = true
    if (!this.write('\x15')) return this.finish(false)
    this.timer = setTimeout(() => this.whenAllowed(() => this.emptied(Date.now() + INPUT_HARD_MAX_MS)), INPUT_SETTLE_MS)
  }

  /** Ctrl+U takes one row of the screen, and a composer can hold several: a text
   *  the CLI put back there. The next text goes in once none is shown. */
  private emptied(deadline: number): void {
    const surface = this.host.surface()
    const left = surface?.complete ? surface.draft : surface?.shown
    if (!left) return this.paste()
    if (Date.now() < deadline) {
      // Backspace joins the emptied row to the one above.
      if (!this.write('\x15\x7f')) return this.finish(false)
      this.timer = setTimeout(() => this.whenAllowed(() => this.emptied(deadline)), INPUT_SETTLE_MS)
    } else if (left === this.boundary?.draft)
      this.paste() // Nothing removes it: the CLI's own words in an empty composer.
    else this.finish(false)
  }

  /** Takes the text back before Enter: its sender knows, nobody is told. */
  withdraw(submission: InputSubmission): boolean {
    if (submission !== this.submission || this.entered || this.over) return false
    this.written = undefined
    this.finish(false)
    return true
  }

  /** Stops without another write. */
  cancel(): void {
    this.over = true
    this.stopWaiting()
  }

  /** Stops and tells the sender that it was not sent; nothing when Enter
   *  reached the CLI before. */
  abandon(): void {
    this.cancel()
    this.report(false)
  }

  /** Tells the sender how it ended, once. */
  report(sent: boolean): void {
    const written = this.written
    this.written = undefined
    if (sent && this.boundary) written?.(sent, this.boundary)
    else written?.(sent)
  }

  private paste(): void {
    const body = this.submission.text.replace(/\r\n?/g, '\n')
    try {
      this.cancelPaste = this.submission.whenShown
        ? this.untilShown(this.submission.whenShown)
        : waitForPaste(
            this.session,
            this.observe,
            body,
            INPUT_HARD_MAX_MS,
            (shown) => this.pasted(shown),
            this.submission.unseen,
          )
    } catch {
      return this.finish(false)
    }
    if (!this.write(`\x1b[200~${body}\x1b[201~`)) this.finish(false)
  }

  private untilShown(whenShown: (seen: () => void) => () => void): () => void {
    const late = setTimeout(() => {
      this.submission.unseen?.()
      this.pasted(false)
    }, SHOWN_MAX_MS)
    const forget = whenShown(() => this.pasted(true))
    return () => {
      clearTimeout(late)
      forget()
    }
  }

  private pasted(shown: boolean): void {
    if (this.over || this.entered) return
    if (!shown) return this.finish(false)
    this.stopWaiting()
    this.whenAllowed(() => this.enter())
  }

  private enter(): void {
    const key = this.submitKey ?? '\r'
    if (!this.write(typeof key === 'string' ? key : key())) return this.finish(false)
    this.entered = true
    try {
      this.host.entered(this)
      this.report(true)
    } catch (error) {
      warnLog('input: the outcome of a sent text was not taken', { sessionId: this.session.id, error: String(error) })
    }
    this.timer = setTimeout(() => this.finish(true), POST_ENTER_SETTLE_MS)
  }

  private allowed(): boolean {
    if (!sessionInputAllowed(this.session, this)) return false
    if (this.observe && this.observe()?.panel !== this.boundary?.panel) return false
    return this.submission.guard?.() !== false
  }

  /** A redraw can withhold the prompt for a moment after Ctrl+U or the paste.
   *  The text waits for it instead of being pasted again; a lasting block still
   *  refuses the write. */
  private whenAllowed(write: () => void): void {
    const deadline = Date.now() + INPUT_HARD_MAX_MS
    const check = () => {
      this.timer = null
      if (this.over) return
      if (this.session.state !== 'running') this.finish(false)
      else if (this.allowed()) write()
      else if (Date.now() >= deadline) this.finish(false)
      else this.timer = setTimeout(check, INPUT_SETTLE_MS)
    }
    check()
  }

  /** False when the CLI is gone. */
  private write(data: string): boolean {
    try {
      this.session.pty.write(data)
      return true
    } catch {
      return false
    }
  }

  private finish(submitted: boolean): void {
    if (this.over) return
    this.cancel()
    this.host.finished(this, submitted)
  }

  private stopWaiting(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.cancelPaste?.()
    this.cancelPaste = undefined
  }
}
