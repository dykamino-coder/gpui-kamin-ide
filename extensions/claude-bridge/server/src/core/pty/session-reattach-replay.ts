import type { PtySession } from '../types/pty'
import { drainMcpTasks } from './mcp-tasks'
import { sessionCliControl } from './session-cli-control'
import { replaySubmissionReceipts } from './submission-receipts'
import { notifySessionAttachmentChanged } from './session-input-coordinator'
import { resendSessionUsage } from './session-statusline'
import { resendSessionTitle, sendToClient } from './session-io'
import { resendImageProgress } from './image-progress'
import { resendUndeliveredMcpCalls } from './session-mcp-call'

/** Restore outstanding state after the session has acquired its new socket. */
export function replayReattachedSession(session: PtySession): void {
  void drainMcpTasks()
  sessionCliControl(session)?.replay()
  session.agentInput?.replay?.()
  replaySubmissionReceipts(session)
  session.lastActivityAt = new Date()
  notifySessionAttachmentChanged(session)
  resendSessionUsage(session)
  resendSessionTitle(session)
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
  resendUndeliveredMcpCalls(session)
}
