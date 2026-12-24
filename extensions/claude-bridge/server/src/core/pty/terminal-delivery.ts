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
import { submitCoordinatedText, sessionInputAllowed } from './session-input-coordinator'

export function terminalDelivery(
  session: PtySession,
  promptWait?: (since: number) => string | undefined,
  steering?: CliControlOptions['steering'],
): SubmissionTransport {
  return {
    holdsWhileBusy: true,
    promptWait,
    ...(steering
      ? {
          steerWait: steering.wait,
          takeBack: steering.takeBack,
          steer(text: string, accepted: () => void, dropped: () => void) {
            submitCoordinatedText(
              session,
              text,
              (sent) => (sent ? accepted() : dropped()),
              undefined,
              undefined,
              steering.key,
            )
            return true
          },
        }
      : {}),
    healthy: () => session.state === 'running',
    submit(text, _fallback, _id, accepted, dropped, _userText, deferred) {
      submitCoordinatedText(session, text, (sent, boundary) => {
        if (sent) accepted?.(boundary)
        else if (!sessionInputAllowed(session)) deferred?.()
        else dropped?.()
      })
      return true
    },
    // Ordinary messages wait in Bridge; only explicit steering can bypass it.
    arm: () => false,
    // A text given to the terminal cannot be taken back.
    withdrawSubmission: () => false,
  }
}
