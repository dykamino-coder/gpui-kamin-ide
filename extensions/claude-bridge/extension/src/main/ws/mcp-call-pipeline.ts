// MCP execution with caller-owned requests, session state and delivery channels.
import type { BrowserWindow } from '@kaminide/host-compat'
import type { McpActivity, PermissionDecision } from '../../shared/types'
import { OutputTail, PREVIEW_LIMIT } from '../mcp/tools/shell-output-tail'
import { callTiming, mcpDiagnostic } from './mcp-diagnostics'
export { callTiming } from './mcp-diagnostics'
import { DURABLE_RESULT_BYTES, MCP_RESULT_LIMITS } from './mcp-result-limits'
import type { McpOutcome } from './mcp-result-outbox'
import { checkTaskChanges } from './mcp-task-completion'
import { progressReporter } from './mcp-progress'
import type { ClientMessage, ServerMessage } from '../../shared/mcp-protocol'
import type { ToolCallContext } from '../mcp/tool-context'
import type { PermissionManager } from '../mcp/permission-manager'
import type { PermissionMode } from './connection-manager'
import { checkToolPermission, withUserWait, type PermissionOutcome } from './mcp-call-permission'
export { checkToolPermission, withUserWait } from './mcp-call-permission'
export { resolveWorkingDirectory as tabWorkingDirectory } from '../utils/working-directory'

export function outcomeActivity(outcome: McpOutcome): Pick<McpActivity, 'status' | 'result'> {
  if (outcome.type === 'mcp:denied') return { status: 'denied', result: outcome.reason }
  const result = outcome.result
  return { status: (result as { isError?: boolean } | null)?.isError === true ? 'failed' : 'completed', result }
}

export interface PendingMcpExecution {
  finishPermissionHook?: (ask: boolean, reason?: string) => void
  finishTaskHook?: (allowed: boolean, reason?: string) => void
  askedAt?: number
  taskHookMs?: number
  rendererSettled?: boolean
  preparation?: boolean
  toolName: string
  input: Record<string, unknown>
  taskOwner?: string
  executorId?: string
  controller?: AbortController
  output?: OutputTail
}

export type PendingPermissionDecision = PermissionDecision | 'cancelled' | 'disconnected'
export function cancelMcpCall(ctx: McpCallCtx, requestId: string, taskOwner?: string): void {
  const call = ctx.pendingMcpCalls.get(requestId)
  if (!call || call.taskOwner !== taskOwner) return
  call.controller?.abort()
  ctx.pendingPermissions.get(requestId)?.('cancelled')
}

export interface McpCallCtx extends Pick<ToolCallContext, 'todos' | 'availableTools'> {
  window: BrowserWindow
  tabId: string
  send: (msg: ClientMessage) => void
  reportDeliveryFailure: () => void
  deliverResult: (outcome: McpOutcome) => Promise<McpOutcome>
  pendingMcpCalls: Map<string, PendingMcpExecution>
  pendingPermissions: Map<string, (decision: PendingPermissionDecision) => void>
  workingDirectory?: () => string | undefined
  commandOwner?: () => string | undefined
  permissionMode: () => PermissionMode
  permissionManager: PermissionManager
  denyMcp: (requestId: string, reason: string) => void
  registerCancellation?: (owner: string, id: string, cancel: () => void) => void
}

/** Run the user's hook command on the host with full PATH/env, send result
 *  back over the WS. Errors caught into a hook:response with stderr +
 *  exitCode 1 + outcome:error. */
export async function handleHookExecute(ctx: McpCallCtx, msg: any): Promise<void> {
  try {
    let verifiedPluginRoot: string | undefined
    if (msg.codexToolHook) {
      const { verifyCodexToolHook } = await import('../hooks/verify-codex-tool-hook')
      const cwd = ctx.workingDirectory?.()
      verifiedPluginRoot = await verifyCodexToolHook(msg, msg.codexToolHook,cwd)
      msg = { ...msg, cwd, payload: { ...msg.payload, cwd }, env: { CLAUDE_BRIDGE_HOOK: '1' } }
    }
    const { handleMonitorTriggerCommand } = await import('../plugin-monitors')
    if (await handleMonitorTriggerCommand(ctx.tabId, String(msg.command ?? ''), msg.payload ?? {}, msg.pluginId)) {
      ctx.send({
        type: 'hook:response',
        requestId: msg.requestId,
        result: {
          stdout: '',
          stderr: '',
          exitCode: 0,
          outcome: 'success',
          durationMs: 0,
        },
      })
      return
    }
    const { executeHook } = await import('../hooks/executor')
    const result = await executeHook(msg, ctx.workingDirectory?.(), {verifiedPluginRoot})
    ctx.send({ type: 'hook:response', requestId: msg.requestId, result })
  } catch (err) {
    ctx.send({
      type: 'hook:response',
      requestId: msg.requestId,
      result: {
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        exitCode: 1,
        outcome: 'error',
        durationMs: 0,
      },
    })
  }
}

/** Handle incoming MCP tool call from server. Stores as pending, checks
 *  permissions, then executes via MCP executor. mcp-activity IPC fires for
 *  pending → completed/failed/denied so the renderer can paint the call row. */
export async function handleMcpCall(
  ctx: McpCallCtx,
  msg: Omit<Extract<ServerMessage, { type: 'mcp:call' }>, 'type'>,
  publishSkills?: () => Promise<void>,
): Promise<void> {
  if (ctx.pendingMcpCalls.has(msg.requestId)) return
  const receivedAt = performance.now()
  const correlation = { requestId: msg.requestId, toolName: msg.toolName }
  mcpDiagnostic('request-received', correlation)
  const controller = new AbortController()
  const call: PendingMcpExecution = {
    preparation: msg.preparation === true && msg.toolName === 'Read' && !msg.executorId,
    toolName: msg.toolName,
    input: msg.input,
    taskOwner: msg.taskOwner,
    executorId: msg.executorId,
    controller,
  }
  ctx.pendingMcpCalls.set(msg.requestId, call)
  if (msg.executorId && msg.taskOwner) ctx.registerCancellation?.(msg.taskOwner, msg.requestId, () => cancelMcpCall(ctx, msg.requestId, msg.taskOwner))
  if (msg.cancelRequested) controller.abort()

  // A detached renderer must not prevent a durably admitted execution from
  // reaching its outcome. Its snapshot is reconciled when the view reattaches.
  const activity = (value: McpActivity): void => {
    try { ctx.window.webContents.send('mcp-activity', ctx.tabId, value) }
    catch (error) { console.warn('[Bridge] MCP activity view unavailable', error) }
  }
  activity({
    ...correlation,
    input: msg.input,
    timestamp: Date.now(),
    status: 'pending',
  })

  let checkedMode: ReturnType<McpCallCtx['permissionMode']> | undefined
  let permission: PermissionOutcome
  // Only time spent waiting on the card counts as user wait. Hook time is work.
  let waitedMs = 0
  try {
    checkedMode = ctx.permissionMode()
    const check = controller.signal.aborted ? { allowed: false as const, reason: 'Execution cancelled before start' } : checkToolPermission(ctx, msg.requestId, msg.toolName, msg.input, msg.permissionHook)
    permission = await check
    if (call.askedAt !== undefined) waitedMs = performance.now() - call.askedAt
  }
  catch (error) { permission = { allowed: false, reason: `Permission check failed: ${String(error)}` } }
  if (call.rendererSettled || ctx.pendingMcpCalls.get(msg.requestId) !== call) return
  mcpDiagnostic(permission.allowed ? 'permission-allowed' : 'permission-denied', correlation)
  if (!permission.allowed || controller.signal.aborted) {
    ctx.denyMcp(msg.requestId, permission.allowed ? 'Permission request cancelled' : permission.reason)
    return
  }
  const start = Date.now()
  const toolStartedAt = performance.now()
  mcpDiagnostic('execution-started', correlation)
  let result: unknown
  try {
    if (publishSkills && msg.toolName === 'ListWorkspaceSkills' && !Object.keys(msg.input).length) await publishSkills()
    const { executeTool } = await import('../mcp/executor')
    if (ctx.pendingMcpCalls.get(msg.requestId) !== call) return
    if (controller.signal.aborted) {
      ctx.denyMcp(msg.requestId, 'Permission request cancelled')
      return
    }
    if (ctx.permissionMode() !== checkedMode) {
      ctx.denyMcp(msg.requestId, 'Workspace permission mode changed before execution')
      return
    }
    result = await executeTool(msg.toolName, msg.input, {
      tabId: ctx.tabId,
      todos: ctx.todos,
      checkTaskChanges: (msg.taskCompletionHook || msg.taskCreationHook) && msg.toolName === 'TodoWrite'
        ? (ids, createdIds) => {
            const done = msg.taskCompletionHook ? ids : []
            const created = msg.taskCreationHook ? createdIds : []
            return done.length || created.length
              ? checkTaskChanges(ctx, call, msg.requestId, done, created)
              : Promise.resolve(undefined)
          }
        : undefined,
      availableTools: ctx.availableTools,
      cwd: ctx.workingDirectory?.(),
      signal: controller.signal,
      resultByteLimit: msg.executorId && msg.taskOwner ? DURABLE_RESULT_BYTES : MCP_RESULT_LIMITS.frameBytes,
      taskDeadlineMs: msg.taskOwner ? msg.taskDeadlineMs : undefined,
      shellOwner: ctx.commandOwner?.(),
      serverSkillCatalog: msg.serverSkillCatalog === true,
      onProgress: msg.progress && !msg.taskOwner ? progressReporter(ctx, msg.requestId, call) : undefined,
      onOutput: (chunk) => {
        if (ctx.pendingMcpCalls.get(msg.requestId) === call) (call.output ??= new OutputTail(PREVIEW_LIMIT)).push(chunk)
      },
    })
  } catch (err) {
    result = { isError: true, content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }] }
  }
  const toolEndedAt = performance.now()
  mcpDiagnostic('execution-finished', {
    ...correlation,
    durationMs: Date.now() - start,
  })
  if (ctx.pendingMcpCalls.get(msg.requestId) !== call) return
  try {
    const delivery = ctx.deliverResult({
      type: 'mcp:response',
      requestId: msg.requestId,
      result: withUserWait(result, waitedMs),
      taskOwner: msg.taskOwner,
      timing: callTiming(receivedAt, toolStartedAt, toolEndedAt, performance.now(), waitedMs, call.taskHookMs),
    })
    // The outbox owns its bounded serialized frame while awaiting an ack.
    result = undefined
    const delivered = await delivery
    if (ctx.pendingMcpCalls.get(msg.requestId) !== call) return
    activity({
      ...correlation,
      input: msg.input,
      timestamp: Date.now(),
      ...outcomeActivity(delivered),
      durationMs: Date.now() - start,
    })
  } catch (error) {
    if (ctx.pendingMcpCalls.get(msg.requestId) !== call) return
    ctx.reportDeliveryFailure()
    activity({
      ...correlation,
      input: msg.input,
      timestamp: Date.now(),
      status: 'failed',
      result: `Delivery failed: ${String(error)}`,
    })
  } finally {
    if (ctx.pendingMcpCalls.get(msg.requestId) === call) ctx.pendingMcpCalls.delete(msg.requestId)
  }
}
