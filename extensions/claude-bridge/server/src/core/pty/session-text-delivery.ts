// Hands a user's text to the session's engine: its own input, the CLI's
// submission queue, or the terminal.
import { pendingNativeDelivery } from '../conversation/turn-context'
import type { PtySession } from '../types/pty'
import type { PrepareSubmission } from './cli-submission-state'
import { acceptsInput } from './prompt-wait'
import { needsTerminalDelivery, sessionCliControl } from './session-cli-control'
import { inputBudget } from './session-input-budget'
import { submitCoordinatedText } from './session-input-coordinator'
import { submitTextToSession } from './session-submit'
import { beginSubmissionDelivery, publishSubmission } from './submission-receipts'
import { sessionStartCommand, trackTerminalCommand } from './terminal-command-receipts'
import { enqueueTerminal } from './terminal-queue'
export function deliverText(
  session: PtySession,
  text: string,
  submissionId: string | undefined,
  prepare: PrepareSubmission,
  deliveryText = text,
): void {
  if (!acceptsInput(session) || (session.conversation && pendingNativeDelivery(session.conversation)))
    return submitTextToSession(session, text, submissionId)
  if (session.agentInput) {
    if (submissionId) beginSubmissionDelivery(session, submissionId)
    session.agentInput.submit(deliveryText, submissionId, text, prepare)
    return
  }
  if (sessionCliControl(session)?.submit(deliveryText, submissionId, text, prepare)) return
  // A command, mention or attachment path goes through the terminal by design;
  // the client warns only when delivery fell back for another reason.
  if (submissionId) {
    const createdAt = Date.now()
    publishSubmission(session, {
      type: 'session:submission',
      sessionId: session.id,
      id: submissionId,
      text,
      state: 'sending',
      cancelable: false,
      ...(needsTerminalDelivery(deliveryText) ? {} : { warning: 'Using native terminal delivery for this message.' }),
      createdAt,
    })
  }
  const cancelled = () => {
    if (submissionId)
      publishSubmission(session, {
        type: 'session:submission',
        sessionId: session.id,
        id: submissionId,
        text,
        state: 'cancelled',
        cancelable: false,
        rejected: true,
        warning: 'Not sent: terminal delivery was cancelled.',
        createdAt: Date.now(),
      })
  }
  enqueueTerminal(
    session,
    (done) => {
      if (!acceptsInput(session)) {
        submitTextToSession(session, text, submissionId)
        done()
        return
      }
      submitCoordinatedText(
        session,
        deliveryText,
        (sent, boundary) => {
          // Typed into the CLI (or dropped): Bridge no longer holds it.
          if (submissionId) inputBudget(session).settle(submissionId)
          if (sent && submissionId)
            trackTerminalCommand(session, submissionId, deliveryText, Date.now(), undefined, undefined, boundary)
          if (submissionId && (!sent || !sessionStartCommand(deliveryText, session)))
            publishSubmission(session, {
              type: 'session:submission',
              sessionId: session.id,
              id: submissionId,
              text,
              state: sent ? 'fallback' : 'cancelled',
              cancelable: false,
              ...(sent
                ? { committed: true }
                : { rejected: true, warning: 'Not sent: terminal delivery was declined.' }),
              createdAt: Date.now(),
            })
          done()
        },
        prepare,
      )
    },
    cancelled,
  )
}
