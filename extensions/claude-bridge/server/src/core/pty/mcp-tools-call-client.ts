// A tool call that the client host runs.
import crypto from 'node:crypto'
import { errorLog } from '../logging'
import { trackForegroundCall } from './mcp-foreground-calls'
import type { McpRequestContext } from './mcp-request-context'
import { truncateMcpResult } from './mcp-result-size'
import type { ToolCall } from './mcp-tools-call'
import { traceEnd, traceStart } from './mcp-trace'
import { ToolDeniedError, waitMeta } from './person-waits'
import { sendMcpCall } from './session-manager'
import { McpCallInterrupted } from './mcp-call-interrupted'
import { isRecord } from '@kamin/bridge-contracts/is-record'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** The host's own MCP result passes as it is, with its images and other blocks;
 *  anything else becomes text. */
function asMcpResult(result: unknown): Record<string, unknown> {
  if (isRecord(result)) {
    const given = result as Record<string, unknown>
    if (Array.isArray(given.content)) return given
  }
  return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }] }
}

export function callClientTool(context: McpRequestContext, call: ToolCall): Response {
  const { body, sessionId, requestSignal, reqStart, sseStreamResponse } = context
  return sseStreamResponse(body.id ?? null, async (onProgress) => {
    // A user interrupt or the CLI's `notifications/cancelled` stops the call
    // on the client host; without it the command ran on (INC-2026-0096).
    const interrupted = new AbortController()
    const release = trackForegroundCall(sessionId, body.id, () => interrupted.abort(new McpCallInterrupted()))
    const traceId = crypto.randomUUID()
    traceStart(traceId, reqStart)
    try {
      const result = await sendMcpCall(
        sessionId,
        call.name,
        call.input,
        requestSignal ? AbortSignal.any([requestSignal, interrupted.signal]) : interrupted.signal,
        traceId,
        ...(onProgress ? [onProgress] : []),
      )
      call.log('ok', { sticky: true, phases: traceEnd(traceId) })
      return await call.finish(truncateMcpResult(asMcpResult(result), call.name))
    } catch (err) {
      const error = errorText(err)
      errorLog('MCP tool call failed', { sessionId, toolName: call.name, error })
      call.log('error', { error, sticky: true, phases: traceEnd(traceId) })
      // Return error as tool result (not JSON-RPC error) so Claude can see it
      return await call.finish({
        content: [{ type: 'text', text: `Error: ${error}` }],
        isError: true,
        ...waitMeta(err instanceof ToolDeniedError ? err.waitedMs : 0),
      })
    } finally {
      release()
    }
  })
}
