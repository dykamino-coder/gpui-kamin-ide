import type { SubmissionAction } from '@kamin/bridge-submissions'
import type { PtySession } from '../types/pty'
import type { Submission } from './cli-submission-state'
import { final } from './cli-submission-state'
import type { SubmissionTransport } from './submission-transport'
import { getSessionInputSnapshot, sessionInputPanelOpen } from './session-input-coordinator'
import { hasPendingTerminalCommand } from './terminal-command-receipts'
import { launchRefusal } from './launch-phase'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'

/** One the CLI already holds goes with the turn that follows the interruption. */
export function interruptible(item: Submission, mod: SubmissionTransport): boolean {
  if (item.state === 'sending') return !!item.cutIn && !!mod.steersQueue
  return item.state === 'queued' || item.state === 'native'
}

export function submissionActions(
  session: PtySession,
  item: Submission,
  mod: SubmissionTransport,
  busy: boolean,
  /** Messages on their way to the CLI let no other one in. */
  occupied = false,
): SubmissionAction[] {
  if (item.state === 'uncertain' && !item.committed) return ['dismiss']
  if (final(item)) return []
  // One that the CLI does not show is on its way, and can still be taken back.
  const unseen = item.state === 'sending' && item.acceptedAt === undefined && !!item.warning && mod.reportsEveryEnd
  const actions: SubmissionAction[] = item.state === 'queued' || unseen ? ['cancel'] : []
  if (item.dialogEpoch) return [...actions, 'close-dialog']
  const input = getSessionInputSnapshot(session)
  if (
    session.pendingElicitations?.size ||
    sessionInputPanelOpen(session) ||
    input.activeKind ||
    input.queuedSubmissions
  )
    return actions
  if (
    item.state === 'queued' &&
    mod.steer &&
    busy &&
    !item.interrupt &&
    !occupied &&
    !input.rawInputDirty &&
    !TERMINAL_COMMAND.test(item.userText) &&
    !hasPendingTerminalCommand(session) &&
    !launchRefusal(session) &&
    !mod.steerWait?.() &&
    mod.healthy()
  )
    actions.push('push')
  if (busy && interruptible(item, mod)) actions.push('interrupt')
  return actions
}
