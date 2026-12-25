// Delivery receipts for a CLI without Bridge's mod whose driver reports its
// turns authoritatively (hooks and status line), such as agy. The CLI's own
// queue takes a message typed mid-turn without an id Bridge could follow, and
// agy 1.5.20 puts that message back into its input line when the turn is
// interrupted, where it stays unsent (live 02.12). So Bridge keeps the message
// itself: the client gets a `queued` receipt with its id at once, the text is
// typed when the CLI is idle again (at once after an interruption), and the
// CLI's stored prompt row is the read receipt (cli-submissions.ts). Ordinary
// messages keep their order until the driver sees the prompt take a line.
// An explicit immediate clarification uses the driver's native submit key
// during a turn; both paths serialize the paste and avoid CLI dialogs.
import type { PtySession } from '../types/pty'
import type { CliControlOptions } from './cli-control-options'
import type { SubmissionTransport } from './cli-submissions'
import type { InputSurface } from './terminal-input-screen'
import type { SubmitKey } from './session-input-guard'
import { sessionInputAllowed, submitWithdrawableText } from './session-input-coordinator'

const BLOCKED = 'Waiting for the CLI permission dialog before sending the immediate clarification.'

interface DeliveryHost {
  /** The CLI asks for a permission. */
  blocked(): boolean
  /** Why the message on its way still waits, for its sender; undefined: it went on. */
  waiting(why?: string): void
}

/** The text was pasted and the CLI has not shown it yet. */
export const UNSEEN = 'Waiting for the CLI to show this message in its input line.'

export function terminalDelivery(
  session: PtySession,
  promptWait?: (since: number) => string | undefined,
  { steering, repaint }: Pick<CliControlOptions, 'steering' | 'repaint'> = {},
  { blocked, waiting }: DeliveryHost = { blocked: () => false, waiting: () => {} },
): SubmissionTransport {
  /** The message on its way: one at a time (cli-submissions.ts). */
  let sending: { id?: string; withdraw: () => boolean } | undefined
  const send = (
    id: string | undefined,
    text: string,
    ended: (sent: boolean, boundary?: InputSurface) => void,
    submitKey?: SubmitKey,
  ) => {
    let over = false
    const withdraw = submitWithdrawableText(session, {
      text,
      submitKey,
      unseen: () => {
        waiting(UNSEEN)
        // A CLI writes only the rows it changed: the text can stand where they do not show it.
        repaint?.()
      },
      written: (sent, ...boundary) => {
        over = true
        sending = undefined
        if (sent) waiting(undefined)
        ended(sent, ...boundary)
      },
    })
    if (!over) sending = { id, withdraw }
  }
  return {
    holdsWhileBusy: true,
    reportsEveryEnd: true,
    promptWait,
    ...(steering
      ? {
          steerWait: () => (blocked() ? BLOCKED : steering.wait()),
          takeBack:
            steering.takeBack &&
            (() => {
              const taken = steering.takeBack!()
              // Asks for the rest of a frame that is not known in full.
              if (taken === undefined) void steering.wait()
              return taken
            }),
          steer(text: string, accepted: () => void, dropped: () => void, id?: string) {
            send(id, text, (sent) => (sent ? accepted() : dropped()), steering.key)
            return true
          },
        }
      : {}),
    healthy: () => session.state === 'running',
    submit(text, _fallback, id, accepted, dropped, _userText, deferred) {
      send(id, text, (sent, boundary) => {
        if (sent) accepted?.(boundary)
        else if (!sessionInputAllowed(session)) deferred?.()
        else dropped?.()
      })
      return true
    },
    // Ordinary messages wait in Bridge; only explicit steering can bypass it.
    arm: () => false,
    withdrawSubmission(id) {
      if (sending?.id !== id || !sending.withdraw()) return false
      sending = undefined
      return true
    },
  }
}
