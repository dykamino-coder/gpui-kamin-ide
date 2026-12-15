import type { McpCallCtx, PendingMcpExecution } from './mcp-call-pipeline'

/** Count active intervals, not results. No timer, payload or durable outbox:
 * only a new unit of work after the interval can produce a progress frame. */
export function progressReporter(ctx: McpCallCtx, requestId: string, call: PendingMcpExecution): () => void {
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
