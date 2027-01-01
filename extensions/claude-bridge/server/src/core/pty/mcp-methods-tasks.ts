import { jsonRpcError } from './mcp-request'
import type { McpRequestContext } from './mcp-request-context'
import { taskPending, taskView, type TaskRecord } from './mcp-task-store'
import { cancelMcpTask, mcpTasks, notifyMcpTask, sendMcpTaskSnapshot } from './mcp-tasks'
import { openToolNotificationStream } from './mcp-tool-notify'
import { getSession } from './session-manager'
import { recordOf } from '@kamin/bridge-contracts/is-record'
export async function handleTasksGet(context: McpRequestContext): Promise<Response> {
  const { body, session, modern, jsonResponse, jsonRpcResponse } = context

  if (!modern) return jsonResponse(jsonRpcError(body.id, -32601, 'Tasks require MCP 2026-07-28'), 400)
  const params = recordOf(body.params)
  const id = params?.taskId
  if (typeof id !== 'string' || id.length > 128 || !/^[!-~]+$/.test(id) || !session.mcpEndpoint)
    return jsonResponse(jsonRpcError(body.id, -32602, 'Invalid taskId'), 400)
  const owner = session.mcpEndpoint.id
  try {
    const task =
      body.method === 'tasks/cancel' ? await cancelMcpTask(session, id, 'cli') : await mcpTasks.get(owner, id)
    if (task && body.method === 'tasks/cancel') notifyMcpTask(session.id, task)
    if (!task) return jsonResponse(jsonRpcError(body.id, -32602, 'Unknown task'), 400)
    if (body.method === 'tasks/update' && !recordOf(params?.inputResponses))
      return jsonResponse(jsonRpcError(body.id, -32602, 'Invalid inputResponses'), 400)
    return jsonResponse(
      jsonRpcResponse(body.id, body.method === 'tasks/get' ? taskView(task) : {}),
      200,
      body.method === 'tasks/get' && !taskPending(task) ? () => mcpTasks.issue(owner, id) : undefined,
    )
  } catch {
    return jsonResponse(jsonRpcError(body.id, -32603, 'Task persistence unavailable'), 503)
  }
}

export async function handleSubscriptionsListen(context: McpRequestContext): Promise<Response> {
  const { c, body, sessionId, session, modern, jsonResponse } = context

  if (!modern || body.id === undefined)
    return jsonResponse(jsonRpcError(body.id, -32602, 'Modern subscription request required'), 400)
  const notifications = recordOf(recordOf(body.params)?.notifications)
  const ids = notifications?.taskIds ?? []
  if (!Array.isArray(ids) || ids.length > 64 || ids.some((id) => typeof id !== 'string' || id.length > 128))
    return jsonResponse(jsonRpcError(body.id, -32602, 'Invalid task subscription'), 400)
  const subscriptionId = body.id
  const open = (tasks: TaskRecord[]) => {
    const response = openToolNotificationStream(sessionId, () => !!getSession(sessionId), c.req.raw.signal, {
      id: subscriptionId,
      toolsListChanged: notifications?.toolsListChanged === true,
      taskIds: tasks.map((task) => task.taskId),
    })
    for (const task of tasks) sendMcpTaskSnapshot(sessionId, task)
    return response
  }
  try {
    return session.mcpEndpoint && ids.length ? await mcpTasks.subscribe(session.mcpEndpoint.id, ids, open) : open([])
  } catch {
    return jsonResponse(jsonRpcError(body.id, -32603, 'Task persistence unavailable'), 503)
  }
}
