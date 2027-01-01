// One MCP tool call from the server, from admission to its delivered outcome:
// permission, execution through the host's tools, and the activity view.
import { MCP_RESULT_LIMITS } from '../session/mcp-results.js'
import { askPerson, checkTaskChanges, checkToolPermission, progressReporter, withUserWait, type PermissionOutcome } from './mcp-permission.js'
import type { McpActivityValue, McpCallCtx, PendingMcpExecution } from './mcp-pipeline-types.js'
import type { McpOutcome } from './mcp-types.js'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type { PostHookCall, PostHookRun } from '@kamin/bridge-contracts/hook-decision'
import { runPostToolHooks, WITHHELD_OUTPUT } from './post-tool-hooks.js'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** Bounds of the durable task executor; a stored result leaves room for its frame. */
export const EXECUTOR_LIMITS = { bytes: 64 * 1024 * 1024, resultBytes: 512 * 1024 }
export const DURABLE_RESULT_BYTES = EXECUTOR_LIMITS.resultBytes - 4096

/** The server's timing fields of a result (`ClientTiming` of the MCP protocol). */
export interface CallTiming {
  queuedMs: number
  permissionWaitMs?: number
  toolMs: number
  taskHookMs?: number
  totalMs: number
}

export function callTiming(
  receivedAt: number, toolStartedAt: number, toolEndedAt: number, sentAt: number,
  permissionWaitMs = 0, taskHookMs?: number,
): CallTiming {
  const ms = (n: number): number => Math.max(0, Math.round(n * 10) / 10)
  return {
    queuedMs: ms(toolStartedAt - receivedAt),
    ...(permissionWaitMs > 0 ? { permissionWaitMs: ms(permissionWaitMs) } : {}),
    toolMs: ms(toolEndedAt - toolStartedAt),
    ...(taskHookMs !== undefined ? { taskHookMs: ms(taskHookMs) } : {}),
    totalMs: ms(sentAt - receivedAt),
  }
}

export function outcomeActivity(outcome: McpOutcome): Pick<McpActivityValue, 'status' | 'result'> {
  if (outcome.type === 'mcp:denied') return { status: 'denied', result: outcome.reason }
  const result = outcome.result
  return { status: (result as { isError?: boolean } | null)?.isError === true ? 'failed' : 'completed', result }
}

export function cancelMcpCall<D extends string>(ctx: McpCallCtx<D>, requestId: string, taskOwner?: string): void {
  const call = ctx.pendingMcpCalls.get(requestId)
  if (!call || call.taskOwner !== taskOwner) return
  call.controller?.abort()
  ctx.pendingPermissions.get(requestId)?.('cancelled')
}

/** An `mcp:call` frame without its type. */
export interface McpCallOffer {
  requestId: string
  toolName: string
  input: Record<string, unknown>
  taskOwner?: string
  executorId?: string
  preparation?: boolean
  cancelRequested?: boolean
  permissionHook?: boolean
  /** The person already allowed this call on the card of the hook that asked. */
  confirmed?: boolean
  taskCompletionHook?: boolean
  taskCreationHook?: boolean
  taskDeadlineMs?: number
  fileOwner?: string
  serverSkillCatalog?: boolean
  authorizeComponent?: boolean
  progress?: boolean
  /** Post hooks this host runs on the result before sending it (post-tool-hooks.ts). */
  postHooks?: PostHookCall[]
}

/** Handle incoming MCP tool call from server. Stores as pending, checks
 *  permissions, then executes via the host's tools. The activity view gets
 *  pending → completed/failed/denied so it can paint the call row. */
export async function handleMcpCall<D extends string>(
  ctx: McpCallCtx<D>,
  msg: McpCallOffer,
  publishSkills?: () => Promise<void>,
): Promise<void> {
  if (ctx.pendingMcpCalls.has(msg.requestId)) return
  const { tools } = ctx
  const receivedAt = performance.now()
  const correlation = { requestId: msg.requestId, toolName: msg.toolName }
  tools.diagnostic('request-received', correlation)
  const controller = new AbortController()
  const call: PendingMcpExecution = {
    preparation: msg.preparation === true && msg.toolName === 'Read' && !msg.executorId,
    toolName: msg.toolName,
    input: msg.input,
    taskOwner: msg.taskOwner,
    executorId: msg.executorId,
    controller,
  }
  const postHooks = ctx.runHook && msg.postHooks?.length ? msg.postHooks : undefined
  if (postHooks) call.output = WITHHELD_OUTPUT
  ctx.pendingMcpCalls.set(msg.requestId, call)
  ctx.commandsChanged?.()
  if (msg.executorId && msg.taskOwner) ctx.registerCancellation?.(msg.taskOwner, msg.requestId, () => cancelMcpCall(ctx, msg.requestId, msg.taskOwner))
  if (msg.cancelRequested) controller.abort()

  // A detached renderer must not prevent a durably admitted execution from
  // reaching its outcome. Its snapshot is reconciled when the view reattaches.
  const activity = (value: McpActivityValue): void => {
    try { emitPageEvent(ctx.window.webContents, 'mcp-activity', ctx.tabId, value) }
    catch (error) { console.warn('[Bridge] MCP activity view unavailable', error) }
  }
  activity({ ...correlation, input: msg.input, timestamp: Date.now(), status: 'pending' })

  let checkedMode: string | undefined
  let permission: PermissionOutcome
  // Only time spent waiting on the card counts as user wait. Hook time is work.
  let waitedMs = 0
  try {
    checkedMode = ctx.permissionMode()
    const check = controller.signal.aborted ? { allowed: false as const, reason: 'Execution cancelled before start' } : checkToolPermission(ctx, msg.requestId, msg.toolName, msg.input, msg.permissionHook, msg.confirmed === true)
    permission = await check
    if (call.askedAt !== undefined) waitedMs = performance.now() - call.askedAt
  }
  catch (error) { permission = { allowed: false, reason: `Permission check failed: ${String(error)}` } }
  if (call.rendererSettled || ctx.pendingMcpCalls.get(msg.requestId) !== call) return
  tools.diagnostic(permission.allowed ? 'permission-allowed' : 'permission-denied', correlation)
  if (!permission.allowed || controller.signal.aborted) {
    ctx.denyMcp(msg.requestId, permission.allowed ? 'Permission request cancelled' : permission.reason)
    return
  }
  const start = Date.now()
  let toolStartedAt = performance.now()
  tools.diagnostic('execution-started', correlation)
  let result: unknown
  const conversation = ctx.conversationId ?? ctx.commandOwner?.()
  const fileChat = ctx.tabId && conversation ? JSON.stringify([ctx.tabId, conversation]) : ''
  let commitRead: (() => void) | undefined
  try {
    if (publishSkills && msg.toolName === 'ListWorkspaceSkills' && !Object.keys(msg.input).length) await publishSkills()
    const execute = await tools.executor()
    if (ctx.pendingMcpCalls.get(msg.requestId) !== call) return
    if (controller.signal.aborted) {
      ctx.denyMcp(msg.requestId, 'Permission request cancelled')
      return
    }
    if (ctx.permissionMode() !== checkedMode) {
      ctx.denyMcp(msg.requestId, 'Workspace permission mode changed before execution')
      return
    }
    result = await execute(msg.toolName, msg.input, {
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
      // The server moves the deadline by the time the card was open; so does this copy of it.
      taskDeadlineMs: msg.taskOwner && msg.taskDeadlineMs !== undefined ? msg.taskDeadlineMs + Math.round(waitedMs) : undefined,
      shellOwner: ctx.commandOwner?.(),
      fileOwner: msg.authorizeComponent ? '' : msg.fileOwner ?? fileChat, fileChat,
      afterRead: msg.toolName === 'Read' ? commit => { commitRead = commit } : undefined,
      serverSkillCatalog: msg.serverSkillCatalog === true,
      onProgress: msg.progress && !msg.taskOwner ? progressReporter(ctx, msg.requestId, call) : undefined,
      onOutput: (chunk) => {
        if (ctx.pendingMcpCalls.get(msg.requestId) !== call) return
        (call.output ??= tools.outputTail()).push(chunk)
        ctx.commandsChanged?.()
      },
      askPerson: async (review) => {
        const askedAt = performance.now()
        const outcome = await askPerson(ctx, msg.requestId, call, review)
        waitedMs += performance.now() - askedAt
        toolStartedAt += performance.now() - askedAt
        return outcome
      },
    })
  } catch (err) {
    result = { isError: true, content: [{ type: 'text', text: `Error: ${errorText(err)}` }] }
  }
  // Authorization of a published resource must never upload its local working copy.
  if (msg.authorizeComponent && msg.toolName === 'Read' && !(result as { isError?: boolean })?.isError)
    result = { content: [] }
  const toolEndedAt = performance.now()
  tools.diagnostic('execution-finished', { ...correlation, durationMs: Date.now() - start })
  if (ctx.pendingMcpCalls.get(msg.requestId) !== call) return
  let ran: PostHookRun[] | undefined
  if (postHooks) {
    const cwd = ctx.workingDirectory?.()
    const checked = await runPostToolHooks(ctx.runHook!, postHooks, { ...correlation, input: msg.input, cwd }, result)
    result = checked.result
    ran = checked.ran
    // Appended context preserves the page. A replacement has no read provenance.
    if (checked.replaced) commitRead = undefined
    if (ctx.pendingMcpCalls.get(msg.requestId) !== call) return
  }
  try {
    const delivery = ctx.deliverResult({
      type: 'mcp:response',
      requestId: msg.requestId,
      result: withUserWait(result, waitedMs),
      taskOwner: msg.taskOwner,
      timing: callTiming(receivedAt, toolStartedAt, toolEndedAt, performance.now(), waitedMs, call.taskHookMs),
      ...(ran ? { postHooks: { ran } } : {}),
    } as McpOutcome)
    // The outbox owns its bounded serialized frame while awaiting an ack.
    result = undefined
    const delivered = await delivery
    if (ctx.pendingMcpCalls.get(msg.requestId) !== call) return
    if (!controller.signal.aborted && delivered.type === 'mcp:response' && !(delivered.result as { isError?: boolean })?.isError) commitRead?.()
    activity({ ...correlation, input: msg.input, timestamp: Date.now(), ...outcomeActivity(delivered), durationMs: Date.now() - start })
  } catch (error) {
    if (ctx.pendingMcpCalls.get(msg.requestId) !== call) return
    ctx.reportDeliveryFailure()
    activity({ ...correlation, input: msg.input, timestamp: Date.now(), status: 'failed', result: `Delivery failed: ${String(error)}` })
  } finally {
    if (ctx.pendingMcpCalls.get(msg.requestId) === call) {
      ctx.pendingMcpCalls.delete(msg.requestId)
      ctx.commandsChanged?.()
    }
  }
}
