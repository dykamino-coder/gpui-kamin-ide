// Send now by default. A message sent while a turn runs goes into that turn
// without a click whenever the engine can take it there: the same offer the
// Send now button is drawn from (submission-actions.ts for Claude and
// Antigravity, codex-held-submissions.ts for ChatGPT). Until the engine can
// take it, it stays queued with the reason, and goes in the moment it can, or
// as the next turn when the running one ends first. The server setting
// `sendCutIn` off brings back the old way: queued for the next turn, Send now
// on request.
//
// Every action a client asks for gets an answer it can see: it runs, or the
// row is published again with the reason and the actions that work now.

import { getSettingBool } from '../config/settings'
import type { PtySession } from '../types/pty'
import { parseTerminalCommand } from '../../shared/terminal-command'
import { engineDriver } from './engine-drivers'

/** Whether a message sent during a turn goes into it without a click. */
export function cutInByDefault(): boolean {
  return getSettingBool('sendCutIn')
}

/** A command that the CLI itself would keep until the turn ends. */
export function waitsForTurn(session: PtySession, text: string): boolean {
  const command = parseTerminalCommand(text)
  return !!command && !engineDriver(session.engine ?? 'claude').turnCommands?.has(command.name)
}

/** A message that may go into a running turn: not a command that waits for its
 *  end, not one the user asked to interrupt for, and not one the engine already
 *  turned away. */
export function mayCutIn(
  session: PtySession,
  item: { userText: string; interrupt?: boolean; steerRefused?: string },
): boolean {
  return !item.interrupt && !item.steerRefused && !waitsForTurn(session, item.userText)
}

/** Why an action the client asked for did not run now. */
export function actionNotTaken(action: string, busy: boolean, why?: string): string {
  if (!busy) return 'The turn has ended: this message goes as the next turn.'
  const name = action === 'interrupt' ? 'Interrupt and send' : 'Send now'
  const reason = why ? `: ${why.replace(/\.$/, '')}` : ''
  return `${name} cannot run right now${reason}. The message stays queued and goes as soon as it can.`
}

/** "Interrupt and send" was asked of the engine: the row says so until the turn ends. */
export const INTERRUPTING = 'Interrupting the current turn before delivering this message.'

/** What stands in the CLI's composer is the person's own. */
export const DRAFT_WAIT = 'The terminal composer has a draft. Clear or send it before delivering this message.'

/** Nothing but the running turn holds the message. */
export const TURN_WAIT = 'Waiting for the CLI to finish its current turn.'

/** The CLI already holds a message for this turn; it reads one only between its steps. */
export const BEHIND_EARLIER =
  'The CLI takes an earlier message first, when its current step ends. This one goes right after it.'

/** The turn asked about has ended, and the CLI is not ready for the message yet. */
export const INTERRUPTED = 'The turn was interrupted. This message goes next.'

/** An action on a message that no longer waits (or that this session never held). */
export function notWaiting(state?: string): string {
  if (state === 'sending' || state === 'native' || state === 'fallback')
    return 'This message is already on its way to the agent: it can no longer be changed.'
  return 'This message is no longer waiting: it was already delivered, cancelled or returned.'
}

/** A session with no message queue to act on: the real reason. */
export function noSubmissionQueue(state: string): string {
  if (state !== 'running') return 'This chat’s agent has stopped: the message was not sent. Send it again.'
  return 'This chat does not hold that message any more. Send it again if it did not arrive.'
}

/** The engine turned a steer away; the message goes as the next turn. */
export function steerRefusedWarning(reason: string): string {
  return `Could not go into the running turn (${reason.replace(/\.$/, '')}). Queued: it goes as the next turn.`
}
