// Cancellation of MCP tasks: the first request records who stopped the task,
// so the CLI's cancelled notice names the cause instead of a generic one.
import type { PtySession } from '../types/pty'
import { errorLog } from '../logging'
import { commandsChanged } from './commands-change'
import type { TaskCancelReason } from './mcp-task-record'
import { taskPending, type TaskRecord } from './mcp-task-store'
import { drainMcpTasks, mcpTasks, notifyMcpTask } from './mcp-tasks'
import { sendToClient } from './session-io'

/** Stops a task the user interrupted: an undelivered one never starts, a
 *  delivered one is cancelled on the client host (the drain loop repeats the
 *  cancel until the client settles it). */
export async function cancelMcpTask(
  session: PtySession,
  taskId: string,
  reason: TaskCancelReason,
): Promise<TaskRecord | undefined> {
  const owner = session.mcpEndpoint?.id
  if (!owner) return
  const task = await mcpTasks.update(owner, taskId, (record) => {
    if (!record.cancelRequested) record.cancelReason = reason
    record.cancelRequested = true
    if (!record.delivered) {
      record.status = 'cancelled'
      record.input = {}
    }
  })
  if (task && taskPending(task)) sendToClient(session.ws, { type: 'mcp:cancel', requestId: taskId, taskOwner: owner })
  if (task) commandsChanged(session.id)
  void drainMcpTasks()
  return task
}

/** Ending a session requests cancellation; it is not an executor receipt. */
export async function cancelEndedSessionTasks(session: PtySession): Promise<void> {
  const owner = session.mcpEndpoint?.id
  if (!owner) return
  for (const task of await mcpTasks.working()) {
    if (task.owner !== owner) continue
    try {
      const ended = await cancelMcpTask(session, task.taskId, 'session-ended')
      if (ended) notifyMcpTask(session.id, ended)
    } catch (error) {
      errorLog('Session task cancellation failed; task remains pending', { taskId: task.taskId, error: String(error) })
    }
  }
}

/** The answer to a call whose client never came back within the detach window (INC-2026-0186). */
export function abandonedRunReason(graceMs: number, asked = false): string {
  const away = `did not come back within ${Math.round(graceMs / 60_000)} minutes`
  return asked
    ? `The KaminIDE app ${away}. When it was last connected this call was still waiting for the user's ` +
        'permission and had not been started. Run it again if it is still needed.'
    : `The KaminIDE app that ran this call ${away}, so its result is lost and the call ends here. ` +
        'Run it again if it is still needed.'
}

/** The tab's client did not come back within the detach window: nothing will ever answer its calls.
 *  A delivered one is settled as lost with the reason, with no re-run, since nobody is there to run it;
 *  an undelivered one is cancelled. So the agents waiting on them end, and nothing stays RUNNING. */
export async function settleAbandonedTasks(session: PtySession, graceMs: number): Promise<void> {
  const owner = session.mcpEndpoint?.id
  if (!owner) return
  for (const task of await mcpTasks.working()) {
    if (task.owner !== owner) continue
    const result = { isError: true, content: [{ type: 'text', text: abandonedRunReason(graceMs, task.person?.asked) }] }
    try {
      const ended = task.delivered
        ? await mcpTasks.settle(owner, task.taskId, result, undefined, task.delivery?.executorId)
        : await cancelMcpTask(session, task.taskId, 'session-ended')
      if (ended) notifyMcpTask(session.id, ended)
    } catch (error) {
      errorLog('Abandoned task settlement failed; task remains pending', { taskId: task.taskId, error: String(error) })
    }
  }
}
