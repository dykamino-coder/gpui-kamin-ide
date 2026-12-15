import type { McpCallCtx, PendingMcpExecution } from './mcp-call-pipeline'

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
