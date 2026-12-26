// A question the chat answers on its card, whatever the engine: the plan
// approval and an MCP `elicitation/create`. The caller waits for the answer
// keyed by the card's request id, so the answer is the result of that very
// request — never text typed into the chat as a new user message. A late or
// repeated answer finds no pending request and is dropped
// (`handleElicitationResponse`).
import { randomUUID } from 'node:crypto'
import type { PtySession } from '../types/pty'
import type { ConnectorQuestion, ElicitationPermission, ElicitationResult } from '../types/elicitation'
import { sendToClient } from './session-io'
import { eventBus } from '../events/bus'
import { runObservedLifecycle } from '../hooks/bridge-lifecycle'
import { inputActivity } from './input-activity'
import { questionLeftOpen } from './questions-left-open'

export interface ChatQuestion {
  toolName: string
  message: string
  requestedSchema?: Record<string, unknown>
  /** The card asks for a tool's permission rather than for an answer. */
  permission?: ElicitationPermission
  /** A connector asks, not the model. */
  connector?: ConnectorQuestion
}

/** What the engine waits for while the card is open, as its Notification hook
 *  reports it: a question (elicitation_dialog) or a permission (permission_prompt). */
export interface ChatQuestionNotice {
  notificationType: 'elicitation_dialog' | 'permission_prompt'
  message: string
}

/** Shows the card in the chat and waits for its answer. The card is re-sent
 *  on reattach (pendingElicitations) and withdrawn from the chat when the
 *  question ends without an answer from it. */
export function askInChat(
  session: PtySession,
  question: ChatQuestion,
  signal: AbortSignal,
  notice?: ChatQuestionNotice,
): Promise<ElicitationResult> {
  const requestId = randomUUID()
  const askedAt = Date.now()
  return new Promise<ElicitationResult>((resolve, reject) => {
    const cleanup = () => {
      session.pendingElicitations.delete(requestId)
      inputActivity(session)
      signal.removeEventListener('abort', abort)
      // An answer from the chat settled its card already; any other end
      // (aborted, answered elsewhere) withdraws it there.
      if (!questionLeftOpen(session, question.toolName))
        sendToClient(session.ws, { type: 'elicitation:resolved', requestId })
    }
    const abort = () => {
      cleanup()
      reject(signal.reason)
    }
    if (signal.aborted) return reject(signal.reason)
    session.pendingElicitations.set(requestId, {
      toolName: question.toolName,
      message: question.message,
      requestedSchema: question.requestedSchema,
      ...(question.permission ? { permission: question.permission } : {}),
      ...(question.connector ? { connector: question.connector } : {}),
      createdAt: askedAt,
      resolve: (result) => {
        cleanup()
        resolve(result)
      },
      reject: (error) => {
        cleanup()
        reject(error)
      },
    })
    signal.addEventListener('abort', abort, { once: true })
    inputActivity(session)
    sendToClient(session.ws, { type: 'elicitation:request', requestId, ...question, askedAt })
    eventBus.emit('elicitation:pending', { sessionId: session.id, requestId, message: question.message })
    if (notice) void runObservedLifecycle(session, { event: 'Notification', ...notice })
  })
}
