// A message Bridge's queue does not take: one without an id (an older client),
// or one to a CLI that has neither the mod nor the queue.
import type { PtySession } from '../types/pty'
import type { CliModTransport } from './cli-mod-transport'
import type { PrepareSubmission } from './cli-submissions'
import { getSessionInputSnapshot, submitCoordinatedText } from './session-input-coordinator'
import { needsTerminalDelivery } from './terminal-delivery-policy'

/** Engine submit intentionally does not expand mentions, pastes or native commands. */
export function engineTakes(session: PtySession, userText: string, submissionId: string | undefined): boolean {
  const input = getSessionInputSnapshot(session)
  return !(
    needsTerminalDelivery(userText) ||
    (!submissionId &&
      (input.rawInputDirty || input.activeKind || input.queuedSubmissions || input.pendingMaintenance.length))
  )
}

/** False: no mod to hand it to. */
export function submitToEngine(
  session: PtySession,
  mod: CliModTransport | undefined,
  text: string,
  prepare?: PrepareSubmission,
): boolean {
  const prepared = prepare?.()
  const engineText = prepared?.text ?? text
  return (
    mod?.submit(
      engineText,
      () =>
        submitCoordinatedText(session, engineText, (sent) => {
          if (sent) prepared?.accepted()
        }),
      undefined,
      prepared?.accepted,
    ) ?? false
  )
}
