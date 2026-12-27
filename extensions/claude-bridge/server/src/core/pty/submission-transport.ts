import type { WhenShown } from './session-paste'
import type { InputSurface } from './terminal-input-screen'

/** How a submission reaches the CLI: its mod (cli-mod-transport.ts), or the
 *  terminal for a CLI without one (terminal-delivery.ts). */
export interface SubmissionTransport {
  healthy(): boolean
  /** `dropped`: the text never reached the CLI (a transport that knows it). */
  submit(
    text: string,
    fallback: () => void,
    submissionId?: string,
    accepted?: (boundary?: InputSurface) => void,
    dropped?: (why?: string) => void,
    userText?: string,
    deferred?: () => void,
  ): boolean
  /** Asks for a free composer; `text`: what is typed there next. */
  arm(submissionId: string, accepted: () => void, fallback: () => void, text?: string): boolean
  /** Tells when the composer shows the message that is typed there under this id. */
  shows?(submissionId: string): WhenShown
  /** Takes a text back that the CLI has not got yet; false when it may have it. */
  withdrawSubmission(submissionId: string): boolean
  /** The CLI's own queue cannot be addressed by id: a message stays with
   *  Bridge, queued, while a turn runs and goes when the CLI is idle again. */
  readonly holdsWhileBusy?: boolean
  /** Why the CLI's prompt does not take a line now (a picker or panel is
   *  open), or has not shown again since the hand-off at `since`. */
  readonly promptWait?: (since: number) => string | undefined
  /** The CLI writes its transcript itself: a prompt it took is stored there, whatever happens to the CLI. */
  readonly storesPrompts?: boolean
  /** Native immediate submission during a turn, retaining the same prompt-row receipt. */
  readonly steer?: (
    text: string,
    accepted: () => void,
    dropped: (why?: string) => void,
    submissionId?: string,
    deferred?: () => void,
  ) => boolean
  readonly steerWait?: () => string | undefined
  /** The person stopped a message on its way. True: the transport drops it before its turn and says
   *  so, or that a turn has begun. False: the terminal's key stops it. */
  stop?(submissionId: string, dropped: () => void, tooLate: () => void): boolean
  /** The CLI gave a message back unread, whoever stopped it. */
  onReturned?: (submissionId: string) => void
  /** A prompt with a note of Bridge's stands in the composer; answers where the note is. */
  onNote?: (text: string, again: boolean) => [number, number][]
  /** The message goes through the CLI's composer, in this form: its stored row is compared with it. */
  onTyped?: (submissionId: string, text: string) => void
  /** Text that is not Bridge's holds the composer. */
  onDraft?: () => void
  /** The CLI keeps a queue of its own for the running turn: several steered texts
   *  go in one after another, and one it holds outlives an interruption. */
  readonly steersQueue?: boolean
  /** The steered text met no turn and still stands in the composer: takes it out
   *  of there. Undefined while the screen does not tell where the text is. */
  readonly takeBack?: () => boolean | undefined
  /** Every text it was given ends as accepted, dropped or deferred, however late:
   *  silence means the text is still on its way, and it can be withdrawn. */
  readonly reportsEveryEnd?: boolean
  /** Last confirmed progress of this particular delivery, not a heartbeat. */
  progressAt?(submissionId: string): number | undefined
}
