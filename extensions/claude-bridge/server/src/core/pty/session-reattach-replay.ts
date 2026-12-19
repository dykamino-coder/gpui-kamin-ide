import type { PtySession } from '../types/pty'
import { drainMcpTasks, settleAbandonedTasks } from './mcp-tasks'
import { sessionCliControl } from './session-cli-control'
import { replaySubmissionReceipts } from './submission-receipts'
import { notifySessionAttachmentChanged } from './session-input-coordinator'
import { engineOrLegacy } from '../engine/engines'
import { engineDriver } from './engine-drivers'
import { resendSessionTitle, sendToClient } from './session-io'
import { resendImageProgress } from './image-progress'
import { resendConversationCost } from './conversation-cost-publisher'
import { pendingMcpCalls, resendUndeliveredMcpCalls } from './session-mcp-call'
import { resendClientElicitationAnswers } from './client-elicitation'

/** Restore outstanding state after the session has acquired its new socket. */
export function replayReattachedSession(session: PtySession): void {
  void drainMcpTasks()
  sessionCliControl(session)?.replay()
  session.agentInput?.replay?.()
  replaySubmissionReceipts(session)
  session.lastActivityAt = new Date()
  notifySessionAttachmentChanged(session)
  engineDriver(engineOrLegacy(session.engine)).reattached?.(session, 'bound')
  resendSessionTitle(session)
  resendConversationCost(session)
  resendImageProgress(session)
  for (const [requestId, pe] of session.pendingElicitations) {
    sendToClient(session.ws, {
      type: 'elicitation:request',
      requestId,
      toolName: pe.toolName,
      message: pe.message,
      requestedSchema: pe.requestedSchema,
      ...(pe.permission ? { permission: pe.permission } : {}),
    })
  }
  // What the server still holds: the client closes any other card of this session.
  const mcpCalls = [...pendingMcpCalls].filter(([, call]) => call.sessionId === session.id).map(([id]) => id)
  sendToClient(session.ws, {
    type: 'session:open-requests',
    elicitations: [...session.pendingElicitations.keys()],
    mcpCalls,
  })
  resendUndeliveredMcpCalls(session)
  resendClientElicitationAnswers(session)
}

/** The other side of a reattach: the detach window lapsed and no client of the tab came back.
 *  Its client-run calls are settled first, while the session still names its tasks; then it ends. */
export function endAbandonedSession(session: PtySession, graceMs: number, end: () => void): void {
  void settleAbandonedTasks(session, graceMs).finally(end)
}
