import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
// An answer to a question the chat could not take (its connection was down):
// the question stays open and its card is offered again, with the reason, so
// the answer is never shown as given while its chat never received it.
export type UndeliveredQuestionKind = 'askUser' | 'elicitation'

export const ANSWER_NOT_DELIVERED = 'Your answer did not reach the chat (it is not connected). Answer again once it is back.'

export function publishQuestionUndelivered(
  window: { isDestroyed?: () => boolean; webContents: { send: (channel: string, ...args: unknown[]) => void } } | null,
  tabId: string,
  requestId: string,
  kind: UndeliveredQuestionKind,
  reason = ANSWER_NOT_DELIVERED,
): void {
  try {
    if (window && !window.isDestroyed?.()) emitPageEvent(window.webContents, 'question-undelivered', tabId, { requestId, kind, reason })
  } catch {
    // A detached view gets the open question again from the next snapshot.
  }
}
