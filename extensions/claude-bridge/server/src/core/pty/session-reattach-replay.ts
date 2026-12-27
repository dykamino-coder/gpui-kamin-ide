import type { PtySession } from '../types/pty'
import { drainMcpTasks, settleAbandonedTasks } from './mcp-tasks'
import { sessionCliControl } from './session-cli-control'
import { replayStreams } from './stream-delivery'
import { replaySubmissionReceipts } from './submission-receipts'
import { notifySessionAttachmentChanged } from './session-input-coordinator'
import { engineOrLegacy } from '../engine/engines'
import { engineDriver } from './engine-drivers'
import { resendSessionTitle, sendToClient } from './session-io'
import { resendImageProgress } from './image-progress'
import { resendCompaction } from './compaction-progress'
import { resendConversationCost } from './conversation-cost-publisher'
import { pendingMcpCalls, resendUndeliveredMcpCalls } from './session-mcp-call'
import { resendClientElicitationAnswers } from './client-elicitation'
import { answerAbandonedCalls, holdForPerson } from './mcp-call-report'
import { abandonedRunReason } from './mcp-task-cancel'

/** Restore outstanding state after the session has acquired its new socket. */
export function replayReattachedSession(session: PtySession): void {
  void drainMcpTasks()
  sessionCliControl(session)?.replay()
  session.agentInput?.replay?.()
  replaySubmissionReceipts(session)
  replayStreams(session)
  session.lastActivityAt = new Date()
  notifySessionAttachmentChanged(session)
  engineDriver(engineOrLegacy(session.engine)).reattached?.(session, 'bound')
  resendSessionTitle(session)
  resendConversationCost(session)
  resendImageProgress(session)
  resendCompaction(session)
  for (const [requestId, pe] of session.pendingElicitations) {
    sendToClient(session.ws, {
      type: 'elicitation:request',
      requestId,
      toolName: pe.toolName,
      message: pe.message,
      requestedSchema: pe.requestedSchema,
      ...(pe.permission ? { permission: pe.permission } : {}),
      ...(pe.connector ? { connector: pe.connector } : {}),
      askedAt: pe.createdAt,
    })
  }
  // What the server still holds: the client closes any other card of this session.
  const mcpCalls = [...pendingMcpCalls].filter(([, call]) => call.sessionId === session.id).map(([id]) => id)
  sendToClient(session.ws, {
    type: 'session:open-requests',
    elicitations: [...session.pendingElicitations.keys()],
    mcpCalls,
  })
  holdForPerson(session) // until this client reports its open cards
  resendUndeliveredMcpCalls(session)
  // Which of the delivered calls this client still runs: a relaunched one reports none and names its process.
  if (mcpCalls.length) sendToClient(session.ws, { type: 'commands:request' })
  resendClientElicitationAnswers(session)
}

/** The other side of a reattach: the detach window lapsed and no client of the tab came back.
 *  Its durable tasks are settled by the endpoint the session keeps after it ends; its ordinary calls are
 *  answered with the reason first, and it ends once those answers reached the CLI. */
export function endAbandonedSession(session: PtySession, graceMs: number, end: () => void): void {
  void settleAbandonedTasks(session, graceMs)
  answerAbandonedCalls(session, (asked) => abandonedRunReason(graceMs, asked), end)
}
