import { nameFileCaller } from './file-caller'
// `tools/call`: which part of Bridge runs the tool, and what of the call is
// checked before it.
import { GATEWAY_PLAN_TOOLS } from '@kamin/bridge-contracts/mcp-tools-plan'
import { engineOrLegacy } from '../engine/engines'
import { codexToolCall, hookToolError } from '../hooks/codex-tool-hooks'
import { runForSession } from '../project-sessions/session-glue'
import { isProjectSessionTool, projectSessionToolsEnabled } from '../project-sessions/tools'
import { observeMcpCall } from '../stats/mcp-catalog'
import { engineDriver } from './engine-drivers'
import { isUndeclaredBuiltin, undeclaredToolMessage } from './host-declaration'
import { supportsTasks } from './mcp-modern'
import { jsonRpcError, logMcpRequest, type ToolsCallRequest } from './mcp-request'
import type { McpRequestContext } from './mcp-request-context'
import { truncateMcpResult } from './mcp-result-size'
import { sessionToolAccess } from './mcp-session-catalog'
import { runTaskShellTool } from './mcp-task-shell-tools'
import type { TaskRecord } from './mcp-task-store'
import { cancelMcpTask, mcpTasks } from './mcp-tasks'
import { callClientTool } from './mcp-tools-call-client'
import { runShellAsTask } from './mcp-tools-call-task'
import type { McpPhases } from './mcp-trace'
import { runPlanModeTool } from './plan-mode-gateway'
import { withToolRules } from './tool-rules'
import { recordOf } from '@kamin/bridge-contracts/is-record'

/** A tool call that may run. */
export interface ToolCall {
  name: string
  input: Record<string, unknown>
  /** The answer, after the hooks have seen the result. `onUnmodified`: they left it as it is. */
  finish(result: unknown, onUnmodified?: () => void): Promise<unknown>
  /** One line of the session's MCP log; `timed` adds how long the call took. */
  log(status: 'ok' | 'error', timed?: { error?: string; sticky?: boolean; phases?: McpPhases }): void
}

export async function handleToolsCall(context: McpRequestContext): Promise<Response> {
  const { body, session, modern, reqStart, jsonResponse, jsonRpcResponse, foregroundResponse } = context
  // The CLI records the tool_use in its transcript before calling the tool.
  session.jsonlWatcher?.poke?.()
  const params = body.params as ToolsCallRequest['params']
  if (params?.arguments !== undefined && !recordOf(params.arguments))
    return jsonResponse(jsonRpcError(body.id, -32602, 'Tool arguments must be an object'), 400)
  const input = params?.arguments ?? {}
  const name = params?.name
  if (typeof name !== 'string' || !name.trim()) {
    logMcpRequest(session, 'tools/call', 'error', 'Missing tool name')
    return jsonResponse(jsonRpcError(body.id, -32602, 'Missing tool name'), 400)
  }
  const method = `tools/call:${name}`
  const refuse = (logged: string, message: string) => {
    logMcpRequest(session, method, 'error', `Unknown tool: ${name}${logged}`)
    return jsonResponse(jsonRpcError(body.id, -32602, message), 400)
  }

  const driver = engineDriver(engineOrLegacy(session.engine))
  if (driver.planModeGateway && GATEWAY_PLAN_TOOLS.some((tool) => tool.name === name)) {
    return foregroundResponse(async (signal) => {
      const result = await runPlanModeTool(session, driver, name, input, signal)
      observeMcpCall(session, name)
      logMcpRequest(session, method, result.isError ? 'error' : 'ok')
      return jsonRpcResponse(body.id, result)
    })
  }
  // A built-in tool the client host did not declare is never forwarded: the
  // host has no executor for it, so the call ends here with the reason.
  if (session.host && isUndeclaredBuiltin(session.host, name)) {
    const message = undeclaredToolMessage(session.host, name)
    return refuse(`: ${message}`, message)
  }
  if (!sessionToolAccess(session, name))
    return refuse(
      '',
      `Unknown tool: ${name}. This session does not offer it now (it was disabled, removed or never declared). Call only tools declared by tools/list; an earlier schema gives no access. Native agent tools are not served here (use project_session_subagents for Bridge subagents).`,
    )

  const hooks = codexToolCall(session, name, input)
  const denied = (await driver.toolLimit?.(session, name, params)) || (hooks && (await context.beforeTool(hooks)))
  if (denied) return jsonResponse(jsonRpcResponse(body.id, hookToolError(denied)))
  if (['Read', 'Write', 'Edit', 'NotebookEdit'].includes(name))
    nameFileCaller(session, input, driver.fileCaller?.(session, params, name, input))
  const call: ToolCall = {
    name,
    input,
    finish: async (result, onUnmodified) => {
      const output = hooks ? await hooks.after(result) : result
      if (output === result) onUnmodified?.()
      const context = driver.callContext?.(params, session)
      return jsonRpcResponse(body.id, withToolRules(session, { name, input, context }, output))
    },
    log: (status, timed = {}) =>
      logMcpRequest(session, method, status, timed.error, Date.now() - reqStart, timed.sticky ?? false, timed.phases),
  }
  observeMcpCall(session, name)

  if (isProjectSessionTool(name) && projectSessionToolsEnabled())
    return foregroundResponse(async (signal) => {
      const result = await runForSession(session, name, input, signal)
      if (result.isError) call.log('error', { error: result.content[0]?.text })
      else call.log('ok')
      return await call.finish(truncateMcpResult(result as unknown as Record<string, unknown>, name))
    })
  return (
    (await answerFromTask(context, call)) ??
    (modern && !hooks?.mustFinishInline && supportsTasks(body.params) && ['Bash', 'PowerShell'].includes(name)
      ? await runShellAsTask(context, call)
      : undefined) ??
    callClientTool(context, call)
  )
}

/** BashOutput/KillShell naming a background MCP task: the task lives here. */
async function answerFromTask(
  { session, jsonResponse }: McpRequestContext,
  call: ToolCall,
): Promise<Response | undefined> {
  let outcome: TaskRecord | undefined
  const answer = await runTaskShellTool(session, call.name, call.input, {
    get: (owner, id) => mcpTasks.get(owner, id),
    cancel: cancelMcpTask,
    outcome: (task) => {
      outcome = task
    },
  })
  if (!answer) return undefined
  call.log(answer.isError ? 'error' : 'ok')
  const original = { ...answer }
  const result = truncateMcpResult(original, call.name)
  let complete = false
  const response = await call.finish(result, () => {
    complete = result === original
  })
  return jsonResponse(
    response,
    200,
    outcome && complete ? () => mcpTasks.issue(outcome!.owner, outcome!.taskId) : undefined,
  )
}
