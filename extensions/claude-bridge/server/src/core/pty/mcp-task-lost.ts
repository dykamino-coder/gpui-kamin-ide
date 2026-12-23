// A durable call whose executor process is gone (INC-2026-0186, third path): the
// KaminIDE app was killed or restarted mid-run, and the relaunched app reattached
// to the same server session. Its journal reports the run 'lost'; nothing will
// ever answer it. A call that only reads runs again on the new instance, and so does
// one whose permission card was still open: it never started, and the new instance
// asks again. Any other call is failed with the reason, so a command never runs twice silently and the
// agent waiting on it continues or ends instead of hanging.
import type { PtySession } from '../types/pty'
import { taskOffer } from '../hooks/call-offer'
import { executors, mcpTasks, notifyMcpTask } from './mcp-tasks'
import { sessionToolAccess } from './mcp-session-catalog'
import { taskDeadline, taskPending } from './mcp-task-store'
import { sendToClient } from './session-io'

export const LOST_RUN_REASON =
  'The KaminIDE app that ran this call was closed or restarted before the call finished, so its result is lost. ' +
  'Bridge does not run a call that can change something a second time; run it again if it is still needed.'

export async function settleLostTask(
  session: PtySession,
  receipt: { requestId: string; taskOwner: string; executorId: string },
): Promise<void> {
  if (receipt.taskOwner !== session.mcpEndpoint?.id || executors.get(session.ws) !== receipt.executorId) return
  const task = await mcpTasks.get(receipt.taskOwner, receipt.requestId)
  if (!task || !taskPending(task) || task.delivery?.executorId !== receipt.executorId) return
  if (task.person?.asked || sessionToolAccess(session, task.toolName) === 'read') {
    sendToClient(session.ws, {
      type: 'mcp:call',
      ...taskOffer(session, task),
      requestId: task.taskId,
      toolName: task.toolName,
      input: task.input,
      taskOwner: task.owner,
      executorId: receipt.executorId,
      taskDeadlineMs: taskDeadline(task),
      rerunLost: true,
    })
    return
  }
  const result = { isError: true, content: [{ type: 'text', text: LOST_RUN_REASON }] }
  await mcpTasks.settle(task.owner, task.taskId, result, undefined, receipt.executorId, (settled) =>
    notifyMcpTask(session.id, settled),
  )
}
