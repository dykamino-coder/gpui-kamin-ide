// Delivery receipts for a CLI without Bridge's mod whose driver reports its
// turns authoritatively (hooks and status line), such as agy. The CLI's own
// queue takes a message typed mid-turn without an id Bridge could follow, and
// agy 1.5.20 puts that message back into its input line when the turn is
// interrupted, where it stays unsent (live 02.12). So Bridge keeps the message
// itself: the client gets a `queued` receipt with its id at once, the text is
// typed when the CLI is idle again (at once after an interruption), and the
// CLI's stored prompt row is the read receipt (cli-submissions.ts). Every
// message goes this way, commands, mentions and attachments included, so they
// reach the CLI in the order the user sent them, and each only once the
// driver sees the CLI's prompt take a line (`promptWait`): not into a picker.
import type { PtySession } from './types'
import type { SubmissionTransport } from './cli-submissions'
import { submitCoordinatedText, sessionInputAllowed } from './session-input-coordinator'

export function terminalDelivery(
  session: PtySession,
  promptWait?: (since: number) => string | undefined,
): SubmissionTransport {
  return {
    holdsWhileBusy: true,
    promptWait,
    healthy: () => session.state === 'running',
    submit(text, _fallback, _id, accepted, dropped, _userText, deferred) {
      submitCoordinatedText(session, text, (sent) => {
        if (sent) accepted?.()
        else if (!sessionInputAllowed(session)) deferred?.()
        else dropped?.()
      })
      return true
    },
    // Nothing is handed to the CLI while it is busy.
    arm: () => false,
    // A text given to the terminal cannot be taken back.
    withdrawSubmission: () => false,
  }
}
