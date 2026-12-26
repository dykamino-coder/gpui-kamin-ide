// A shell command as a durable task. Its run survives a server restart, but one
// that ends within the grace window answers inline: a handle for every short
// command makes the CLI background it and the agent wait on a notification.
import { warnLog } from '../logging'
import { trackForegroundCall } from './mcp-foreground-calls'
import { jsonRpcError } from './mcp-request'
import type { McpRequestContext } from './mcp-request-context'
import { truncateMcpResult } from './mcp-result-size'
import { TaskAdmissionError, TaskPersistenceQueueError } from './mcp-task-admission'
import { requestTaskCancellation } from './mcp-task-shell-tools'
import { TASK_LIMITS, taskPending, taskView, type TaskRecord } from './mcp-task-store'
import { awaitMcpTask, cancelMcpTask, createMcpTask, mcpTasks } from './mcp-tasks'
import type { ToolCall } from './mcp-tools-call'
import { traceEnd, traceStart } from './mcp-trace'
import { failedAfterWait } from './person-waits'
import { McpCallInterrupted } from './mcp-call-interrupted'

/** Undefined when the session cannot keep tasks: the call goes to the client as usual. */
export async function runShellAsTask(context: McpRequestContext, call: ToolCall): Promise<Response | undefined> {
  const { body, session, reqStart, jsonResponse, sseStreamResponse } = context
  let handle: Record<string, unknown> | undefined
  try {
    // Admission must survive a restart even while the caller waits inline.
    handle = await createMcpTask(session, call.name, call.input)
  } catch (error) {
    return admissionRefused(context, error)
  }
  if (!handle) return undefined
  if (call.input.run_in_background === true) return jsonResponse(await call.finish(handle))
  const taskId = String(handle.taskId)
  traceStart(taskId, reqStart)
  // The task whose outcome this answer carries: it is issued once delivered.
  let answered: TaskRecord | undefined
  return sseStreamResponse(
    body.id ?? null,
    () => answerInline(context, call, handle, taskId, (task) => (answered = task)),
    false,
    async () => {
      if (answered) await mcpTasks.issue(answered.owner, answered.taskId, true)
    },
  )
}

function admissionRefused({ body, sessionId, jsonResponse }: McpRequestContext, error: unknown): Response {
  if (error instanceof TaskAdmissionError) {
    const { reason } = error
    warnLog('MCP task admission refused', { sessionId, reason })
    const tooLarge = reason === 'input_bytes'
    const message = `Task admission refused (${reason}); command was not started. Existing tasks remain available until expiry.`
    return jsonResponse(
      jsonRpcError(body.id, tooLarge ? -32602 : -32000, message, { reason, executionStarted: false }),
      tooLarge ? 400 : 503,
    )
  }
  const reason = error instanceof TaskPersistenceQueueError ? 'persistence_queue' : 'persistence_unavailable'
  warnLog('MCP task admission refused', { sessionId, reason })
  const message =
    'Task persistence unavailable; execution is not confirmed. Inspect the command outcome before retrying.'
  return jsonResponse(jsonRpcError(body.id, -32000, message, { reason, executionStarted: 'unknown' }), 503)
}

/** The command's own result when it ends within the grace window or is
 *  interrupted, else the handle of the task that runs on. */
async function answerInline(
  { body, session, requestSignal }: McpRequestContext,
  call: ToolCall,
  handle: Record<string, unknown>,
  taskId: string,
  carries: (task: TaskRecord) => void,
): Promise<unknown> {
  const owner = session.mcpEndpoint!.id
  // An interrupt stops the command instead of leaving it as a
  // background task nobody asked for (INC-2026-0096).
  const interrupted = new AbortController()
  let stopping: ReturnType<typeof requestTaskCancellation> | undefined
  const release = trackForegroundCall(session.id, body.id, () => {
    stopping = requestTaskCancellation(session, taskId, cancelMcpTask, undefined, 'interrupt')
    interrupted.abort(new McpCallInterrupted())
  })
  try {
    let task: TaskRecord | undefined
    let cancellation: Awaited<NonNullable<typeof stopping>> | undefined
    try {
      task = await awaitMcpTask(
        owner,
        taskId,
        TASK_LIMITS.foregroundGraceMs,
        requestSignal ? AbortSignal.any([requestSignal, interrupted.signal]) : interrupted.signal,
      )
      // Cancellation and promotion can both race an executor's result.
      // Finish those writes, then inspect their actual committed state.
      if (task?.status === 'working')
        task = await mcpTasks.persist(owner, taskId, (record) => {
          record.background = true
        })
      cancellation = stopping ? await stopping : undefined
      if (cancellation) task = await mcpTasks.get(owner, taskId)
    } catch (error) {
      // A Stop is answered by its own outcome, tied to the task, even
      // when the store refuses to show the record (an overloaded queue).
      if (!stopping) throw error
      cancellation = await stopping
      task = undefined
    }
    if ((task?.status === 'completed' || task?.status === 'cancelled') && task.result) {
      const ended = task
      const result = truncateMcpResult(task.result, call.name)
      const response = await call.finish(result, () => {
        if (result === ended.result) carries(ended)
      })
      call.log('ok', { phases: traceEnd(taskId) })
      return response
    }
    if (task?.status === 'failed' && task.error) {
      carries(task)
      const waited = failedAfterWait(task)
      if (waited) return await call.finish(waited)
      return jsonRpcError(body.id, task.error.code, task.error.message)
    }
    const running = {
      ...(task ? taskView(task) : handle),
      resultType: 'task',
      ...(cancellation ? { content: cancellation.content, isError: cancellation.isError } : {}),
    }
    return await call.finish(running, () => {
      if (task && !taskPending(task)) carries(task)
    })
  } finally {
    traceEnd(taskId)
    release()
  }
}
