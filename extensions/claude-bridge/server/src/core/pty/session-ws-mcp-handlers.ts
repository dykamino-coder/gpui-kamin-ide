import { checkTaskChanges } from '../hooks/task-completed'
import { errorLog } from '../logging'
import { rememberCommandResult } from './commands'
import { settlePreparationAttachment } from './conversation-media'
import { checkMcpPermission } from './mcp-permission'
import { mcpTasks, receiveMcpReceipt, registerMcpExecutor, settleMcpTask } from './mcp-tasks'
import { settleLostTask } from './mcp-task-lost'
import { noticeClientStoppedCall } from '../hooks/stopped-call-notice'
import { noteClientRan } from '../hooks/client-post-hooks'
import { traceAnswered } from './mcp-trace'
import { sendToClient } from './session-io'
import { getSession, handleElicitationResponse as settleElicitationResponse } from './session-manager'
import { reportMcpProgress, settleMcpResult } from './session-mcp-call'
import type { SocketContext, SocketMessage } from './session-ws-context'
export async function handleMcpTodoCheck(
  ctx: SocketContext,
  msg: SocketMessage<'mcp:todo-check' | 'mcp:permission-check'>,
): Promise<void> {
  if (!ctx.authenticatedSessionId || ctx.sessionWsMap.get(ctx.authenticatedSessionId) !== ctx.ws) return
  const session = getSession(ctx.authenticatedSessionId)
  if (session?.ws !== ctx.ws) return
  if (msg.type === 'mcp:todo-check') await checkTaskChanges(session, msg.requestId, msg.ids, msg.createdIds)
  else await checkMcpPermission(session, msg.requestId)
  return
}
export async function handleMcpProgress(ctx: SocketContext, msg: SocketMessage<'mcp:progress'>): Promise<void> {
  if (!ctx.authenticatedSessionId || ctx.sessionWsMap.get(ctx.authenticatedSessionId) !== ctx.ws) return
  reportMcpProgress(ctx.authenticatedSessionId, msg.requestId, msg.step)
  return
}
export async function handleMcpExecutorReady(
  ctx: SocketContext,
  msg: SocketMessage<'mcp:executor-ready' | 'mcp:receipt'>,
): Promise<void> {
  if (!ctx.authenticatedSessionId || ctx.sessionWsMap.get(ctx.authenticatedSessionId) !== ctx.ws) return
  const session = getSession(ctx.authenticatedSessionId)
  if (!session) return
  try {
    if (msg.type === 'mcp:executor-ready') registerMcpExecutor(session, msg.executorId)
    // A run lost with a killed or restarted app is re-run (reads) or failed, never left pending.
    else if (msg.sessionId === ctx.authenticatedSessionId)
      await (msg.state === 'lost' ? settleLostTask(session, msg) : receiveMcpReceipt(session, msg))
  } catch (error) {
    errorLog('MCP executor receipt failed; host will retry', { error: String(error) })
  }
  return
}
export async function handleMcpResponse(
  ctx: SocketContext,
  msg: SocketMessage<'mcp:response' | 'mcp:denied'>,
): Promise<void> {
  if (settlePreparationAttachment(ctx.ws, msg)) {
    sendToClient(ctx.ws, { type: 'mcp:result-ack', requestId: msg.requestId, accepted: true })
    return
  }
  if (!ctx.authenticatedSessionId || ctx.sessionWsMap.get(ctx.authenticatedSessionId) !== ctx.ws) return
  if (msg.type === 'mcp:response') traceAnswered(msg.requestId, msg.timing)
  let accepted: boolean
  try {
    const session = getSession(ctx.authenticatedSessionId)
    // A task's post hooks the client ran, recorded before the result can reach an engine relay.
    const task =
      msg.taskOwner && msg.type === 'mcp:response' ? await mcpTasks.get(msg.taskOwner, msg.requestId) : undefined
    if (task && session && msg.type === 'mcp:response')
      noteClientRan(session.id, task.toolName, task.input, msg.postHooks)
    accepted = msg.taskOwner
      ? msg.sessionId === ctx.authenticatedSessionId && !!session && (await settleMcpTask(session, msg))
      : settleMcpResult(ctx.authenticatedSessionId, msg)
    if (accepted && session) {
      if (msg.type === 'mcp:response') noticeClientStoppedCall(session, msg.postHooks)
      rememberCommandResult(session, msg.requestId, msg.type === 'mcp:response' ? msg.result : msg.reason)
    }
  } catch (error) {
    errorLog('MCP outcome persistence failed; host will retry', {
      requestId: msg.requestId,
      error: String(error),
    })
    return
  } // no ack until durable settlement; outbox retries
  sendToClient(ctx.ws, {
    type: 'mcp:result-ack',
    taskOwner: msg.taskOwner,
    executorId: msg.executorId,
    sessionId: ctx.authenticatedSessionId,
    requestId: msg.requestId,
    accepted,
  })
  return
}
export async function handleHookResponse(ctx: SocketContext, msg: SocketMessage<'hook:response'>): Promise<void> {
  // Local hook executor in the client host returned its result.
  const { handleLocalHookResponse } = await import('../hooks/dispatcher')
  handleLocalHookResponse(ctx.ws, msg.requestId, msg.result)
  return
}
export async function handleElicitationResponse(
  ctx: SocketContext,
  msg: SocketMessage<'elicitation:response'>,
): Promise<void> {
  if (!ctx.authenticatedSessionId) return
  settleElicitationResponse(ctx.authenticatedSessionId, msg.requestId, msg.action, msg.content)
  return
}
