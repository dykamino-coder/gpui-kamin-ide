// One MCP request and the ways to answer it, handed to the method handlers.
import type { Context } from 'hono'
import { askForHook } from '../hooks/hook-ask'
import type { codexToolCall } from '../hooks/codex-tool-hooks'
import type { PtySession } from '../types/pty'
import { trackForegroundCall } from './mcp-foreground-calls'
import { mcpProgress } from './mcp-progress'
import type { JsonRpcRequest, ToolsCallRequest } from './mcp-request'
import { sseResponse } from './mcp-sse-response'
import { deliveredByteStream, type DeliveryFrame } from './mcp-tool-notify'
import { McpCallInterrupted } from './mcp-call-interrupted'
import { recordOf } from '@kamin/bridge-contracts/is-record'

export interface McpRequestContext {
  c: Context
  body: JsonRpcRequest
  sessionId: string
  session: PtySession
  modern: boolean
  requestSignal: AbortSignal | undefined
  reqStart: number
  /** Aborts when the CLI closes the answer's stream before its end. */
  disconnected: AbortController
  jsonResponse(data: unknown, status?: number, delivered?: () => Promise<void>): Response
  jsonRpcResponse(id: string | number | undefined, result: unknown): unknown
  sseStreamResponse(
    id: string | number | null,
    work: (onProgress?: (step: number) => void) => Promise<unknown>,
    abortOnDisconnect?: boolean,
    delivered?: () => Promise<void>,
  ): Response
  /** Work of the server itself: it also stops on CLI cancellation and disconnect. */
  foregroundResponse(work: (signal: AbortSignal) => Promise<unknown>): Response
  /** Why the hooks refuse the tool, if they do. */
  beforeTool(hooks: NonNullable<ReturnType<typeof codexToolCall>>): Promise<string | undefined>
}

export function mcpRequestContext(
  c: Context,
  body: JsonRpcRequest,
  session: PtySession,
  modern: boolean,
): McpRequestContext {
  const sessionId = session.id
  const disconnected = new AbortController()
  // Required by the Streamable HTTP spec before the modern revision.
  const headers: Record<string, string> = modern ? {} : { 'Mcp-Session-Id': sessionId }

  function jsonResponse(data: unknown, status = 200, delivered?: () => Promise<void>): Response {
    const text = JSON.stringify(data)
    const res = c.newResponse(text, status as 200, { 'Content-Type': 'application/json' })
    for (const [name, value] of Object.entries(headers)) res.headers.set(name, value)
    if (!delivered) return res
    const once = new ReadableStream<DeliveryFrame>({
      start(controller) {
        controller.enqueue({ bytes: new TextEncoder().encode(text), delivered })
        controller.close()
      },
    })
    return new Response(deliveredByteStream(once), { status: res.status, headers: res.headers })
  }

  const sseStreamResponse: McpRequestContext['sseStreamResponse'] = (id, work, abortOnDisconnect, delivered) =>
    sseResponse(
      {
        sessionId,
        id,
        headers,
        progress:
          body.method === 'tools/call' && body.id != null
            ? mcpProgress((body.params as ToolsCallRequest['params'])?._meta?.progressToken)
            : undefined,
        onDisconnect: () => {
          if (modern || abortOnDisconnect) disconnected.abort()
        },
        delivered,
      },
      work,
    )

  /** Runs `work` until the CLI cancels the call, or goes away. */
  async function whileWanted<T>(why: Error | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const stopped = new AbortController()
    const release = trackForegroundCall(sessionId, body.id, () => stopped.abort(why))
    try {
      return await work(AbortSignal.any([c.req.raw.signal, disconnected.signal, stopped.signal]))
    } finally {
      release()
    }
  }

  return {
    c,
    body,
    sessionId,
    session,
    modern,
    requestSignal: modern ? AbortSignal.any([c.req.raw.signal, disconnected.signal]) : undefined,
    reqStart: Date.now(),
    disconnected,
    jsonResponse,
    jsonRpcResponse: (id, result) => ({
      jsonrpc: '2.0',
      id: id ?? null,
      result: modern ? modernResult(result) : result,
    }),
    sseStreamResponse,
    foregroundResponse: (work) =>
      sseStreamResponse(body.id ?? null, () => whileWanted(new McpCallInterrupted(), work), true),
    beforeTool: (hooks) =>
      whileWanted(undefined, async (signal) => {
        const reason = await hooks.before((tool, input, why) => askForHook(session, tool, input, why, signal))
        return reason || (signal.aborted || session.teardown ? 'Tool cancelled before execution.' : undefined)
      }),
  }
}

function modernResult(result: unknown): Record<string, unknown> {
  return {
    resultType: 'complete',
    ...recordOf(result),
    _meta: {
      ...recordOf(recordOf(result)?._meta),
      'io.modelcontextprotocol/serverInfo': { name: 'open-claude-bridge-user-tools', version: '4.0.0' },
    },
  }
}
