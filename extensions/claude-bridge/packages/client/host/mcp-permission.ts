// The permission gate of one MCP tool call, and the task hooks a TodoWrite
// waits on. Policy, rules and the card live in the host (McpCallCtx).
import type { McpCallCtx, PendingMcpExecution, PermissionOutcome } from './mcp-pipeline-types.js'
import { CONNECTION_LOST } from './elicitations.js'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type { ExtensionReview } from '@kamin/bridge-contracts/extension-review'

export type { PermissionOutcome } from './mcp-pipeline-types.js'
const EXTENSIONS_READ_ONLY = 'The chat is in Plan or read-only mode, where extensions cannot be changed. The user was not asked. Say what you want to change, and do it once the user leaves this mode.'

/** Preserve who denied a call; lifecycle cancellation is not a user response. */
export function checkToolPermission<D extends string>(
  ctx: McpCallCtx<D>,
  requestId: string,
  toolName: string,
  input: Record<string, unknown>,
  permissionHook = false,
  /** The person allowed this very call on the card of the hook that asked. */
  confirmed = false,
): PermissionOutcome | Promise<PermissionOutcome> {
  // Internal resource/prompt relays are continuations of an MCP protocol
  // request, not model-invokable shell tools. They are never advertised in
  // tools/list and must not surface a misleading permission dialog.
  if (ctx.tools.catalogRelay(toolName)) return { allowed: true }
  // User permissions.deny rules always win, even in bypassPermissions mode,
  // matching Claude CLI's deny precedence across all engines.
  const matchedDeny = ctx.tools.denyRule(toolName, input, ctx.workingDirectory?.())
  if (matchedDeny) {
    return { allowed: false, reason: `Permission denied by user deny rule: ${matchedDeny}` }
  }
  const unavailable = ctx.tools.unavailable(toolName, ctx.availableTools)
  if (unavailable) return { allowed: false, reason: unavailable }
  const mode = ctx.permissionMode()
  if (mode === 'bypassPermissions') return { allowed: true }

  const category = ctx.permissionManager.getToolCategory(toolName)
  if (mode === 'readOnly' && category === 'extension') return { allowed: false, reason: EXTENSIONS_READ_ONLY }

  // Asking for a decision must remain possible while planning. UI tools do
  // not grant workspace access; subsequent writes still pass this gate.
  if (mode === 'readOnly' && category !== 'read-only' && category !== 'ui') {
    return { allowed: false, reason: 'Workspace tool blocked by read-only policy' }
  }
  const decision = ctx.permissionManager.checkPermission(toolName, input, mode === 'acceptEdits')
  if (decision === 'allow') return { allowed: true }
  if (decision === 'deny' || mode === 'dontAsk') return { allowed: false, reason: 'Permission denied by policy' }

  const call = ctx.pendingMcpCalls.get(requestId)
  if (permissionHook) {
    if (!call || call.controller?.signal.aborted) return { allowed: false, reason: 'Permission request cancelled' }
    return new Promise<PermissionOutcome>(resolve => {
      const signal = call.controller?.signal
      const cancel = () => finish(false, 'Permission request cancelled')
      const timer = setTimeout(() => finish(false, 'PermissionRequest hook timed out'), 15_000)
      const finish = (ask: boolean, reason?: string) => {
        if (call.finishPermissionHook !== finish) return
        delete call.finishPermissionHook
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        if (ask !== true || reason || signal?.aborted || ctx.pendingMcpCalls.get(requestId) !== call ||
            ctx.permissionMode() !== mode) {
          resolve({ allowed: false, reason: reason || 'Permission request cancelled' })
          return
        }
        // Hook success only permits the normal check to continue. Re-read
        // policy in case a rule changed while the hook was executing.
        try {
          resolve(checkToolPermission(ctx, requestId, toolName, input, false, confirmed))
        } catch {
          resolve({ allowed: false, reason: 'Permission recheck failed' })
        }
      }
      call.finishPermissionHook = finish
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        ctx.send({ type: 'mcp:permission-check', requestId })
      } catch {
        finish(false, 'Permission request delivery failed')
      }
    })
  }

  if (confirmed) return { allowed: true }
  if (call) call.askedAt = performance.now()
  return askOnCard(ctx, requestId, toolName, input)
}

/** Shows a running tool's `review` to the person, whatever the mode and the rules of the chat allow. */
export async function askPerson<D extends string>(
  ctx: McpCallCtx<D>, requestId: string, { toolName, input, controller }: PendingMcpExecution, review: ExtensionReview,
): Promise<PermissionOutcome> {
  if (controller?.signal.aborted) return { allowed: false, reason: 'Permission request cancelled' }
  const outcome = await askOnCard(ctx, requestId, toolName, input, review)
  return outcome.allowed && ctx.permissionMode() === 'readOnly' ? { allowed: false, reason: EXTENSIONS_READ_ONLY } : outcome
}

function askOnCard<D extends string>(
  ctx: McpCallCtx<D>, requestId: string, toolName: string, input: Record<string, unknown>, review?: ExtensionReview,
): Promise<PermissionOutcome> {
  return new Promise<PermissionOutcome>((resolve) => {
    const settle = (outcome: PermissionOutcome, closed?: typeof CONNECTION_LOST): boolean => {
      // Replies saved by an old renderer or teardown cannot grant a session rule.
      if (ctx.pendingPermissions.get(requestId) !== respond) return false
      ctx.pendingPermissions.delete(requestId)
      ctx.commandsChanged?.()
      resolve(outcome)
      try {
        emitPageEvent(ctx.window.webContents, 'permission-resolved', ctx.tabId, { requestId, ...(closed ? { closed } : {}) })
      } catch {
        // A detached view receives the reconciled workspace snapshot on attach.
      }
      return true
    }
    const respond = (decision: string): void => {
      const reason = decision === 'deny' ? 'User denied permission'
        : decision === 'cancelled' ? 'Permission request cancelled'
        : decision === 'disconnected' ? 'Permission request cancelled: connection disconnected'
        : decision === 'allow_once' || decision === 'allow_session' || decision === 'always' ? undefined
        : 'Invalid permission decision'
      const closed = decision === 'disconnected' ? CONNECTION_LOST : undefined
      if (!settle(reason ? { allowed: false, reason } : { allowed: true }, closed)) return
      if (!review && (decision === 'allow_session' || decision === 'always')) {
        ctx.permissionManager.setSessionPermission(toolName, 'allow')
      }
    }
    // Register first: publication can synchronously answer or fail.
    ctx.pendingPermissions.set(requestId, respond)
    // The server stops the call's deadline while the report names it as waiting.
    ctx.commandsChanged?.()
    try {
      const category = ctx.permissionManager.getToolCategory(toolName)
      emitPageEvent(ctx.window.webContents, 'permission-request', ctx.tabId, { requestId, toolName, input, category, askedAt: Date.now(), ...(review ? { review } : {}) })
    } catch (error) {
      settle({ allowed: false, reason: `Permission request delivery failed: ${error instanceof Error ? error.message : String(error)}` })
    }
  })
}

/** The result with the time its call waited for the person's permission, in
 *  its MCP `_meta` ("bridge/userWaitMs"): the CLI keeps `_meta` on the result
 *  row of its transcript, so the chat leaves that wait out of the turn's
 *  worked time. A duration only: the two clocks never need to agree. */
export function withUserWait(result: unknown, waitedMs: number): unknown {
  const ms = Math.round(waitedMs)
  if (ms < 1 || !result || typeof result !== 'object' || Array.isArray(result)) return result
  const meta = (result as { _meta?: unknown })._meta
  const own = meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {}
  return { ...result, _meta: { ...own, 'bridge/userWaitMs': ms } }
}

/** The permission card has already been resolved. A task veto is a tool
 * error, never a second permission dialog or a rule for future calls. */
export function checkTaskChanges(
  ctx: Pick<McpCallCtx, 'send' | 'pendingMcpCalls'>, call: PendingMcpExecution, requestId: string, ids: string[], createdIds: string[] = [],
): Promise<string | undefined> {
  const signal = call.controller?.signal
  const cancelled = 'Task check cancelled'
  if (signal?.aborted || ctx.pendingMcpCalls.get(requestId) !== call) return Promise.resolve(cancelled)
  const started = performance.now()
  return new Promise(resolve => {
    const abort = () => finish(false, cancelled)
    const timer = setTimeout(() => finish(false, 'Task hook timed out'), 15000)
    const finish = (allowed: boolean, reason?: string) => {
      if (call.finishTaskHook !== finish) return
      call.taskHookMs = performance.now() - started
      delete call.finishTaskHook
      signal?.removeEventListener('abort', abort)
      clearTimeout(timer)
      resolve(allowed === true && !reason && !signal?.aborted && ctx.pendingMcpCalls.get(requestId) === call
        ? undefined : reason || cancelled)
    }
    call.finishTaskHook = finish
    signal?.addEventListener('abort', abort, { once: true })
    try {
      ctx.send({ type: 'mcp:todo-check', requestId, ids, ...(createdIds.length ? { createdIds } : {}) })
    } catch {
      abort()
    }
  })
}

/** Count active intervals, not results. No timer, payload or durable outbox:
 * only a new unit of work after the interval can produce a progress frame. */
export function progressReporter(ctx: Pick<McpCallCtx, 'send' | 'pendingMcpCalls'>, requestId: string, call: PendingMcpExecution): () => void {
  let next = performance.now() + 10_000
  let step = 0
  return () => {
    const now = performance.now()
    if (now < next || call.controller?.signal.aborted || ctx.pendingMcpCalls.get(requestId) !== call) return
    next = now + 10_000
    try {
      ctx.send({ type: 'mcp:progress', requestId, step: ++step })
    } catch {
      // The connection may have closed. Only the final outcome needs delivery.
    }
  }
}
