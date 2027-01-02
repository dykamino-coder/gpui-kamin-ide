// Where the chat keeps a command that the engine's transcript has no line of: a
// side question with its answer, an information command. Its time cannot tell.
// An answer is stored with the time of its end, so a question asked while it was
// written would jump above all of it once it is stored.
import type { PtySession } from '../types/pty'
import type { PublishedSubmissionReceipt } from '@kamin/bridge-submissions'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import { writtenAnswer } from './stream-delivery'

export type ReceiptPlace = Pick<PublishedSubmissionReceipt, 'afterMessage'>

/** The place is taken once, when the command leaves the queue, and stays. */
export function receiptPlace(
  session: PtySession,
  text: string,
  receipt: PublishedSubmissionReceipt,
  taken: ReceiptPlace | undefined,
): ReceiptPlace | undefined {
  if (taken || receipt.state === 'queued' || !TERMINAL_COMMAND.test(text)) return taken
  const afterMessage = writtenAnswer(session)
  return afterMessage ? { afterMessage } : {}
}
