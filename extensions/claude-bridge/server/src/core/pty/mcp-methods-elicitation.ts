import { debugLog } from '../logging'
import { gatewayElicitation } from './mcp-elicitation'
import { trackForegroundCall } from './mcp-foreground-calls'
import { logMcpRequest } from './mcp-request'
import type { McpRequestContext } from './mcp-request-context'
import { McpCallInterrupted } from './mcp-call-interrupted'
import { getSessionWs } from './session-ws-sockets'
export async function handleElicitationCreate(context: McpRequestContext): Promise<Response> {
  const { c, body, sessionId, session, reqStart, disconnected, jsonResponse, jsonRpcResponse, sseStreamResponse } =
    context

  const params = body.params as
    | {
        message?: string
        requestedSchema?: Record<string, unknown>
      }
    | undefined

  const message = params?.message || ''
  const requestedSchema = params?.requestedSchema

  debugLog('Elicitation request', {
    sessionId,
    message: message.slice(0, 100),
  })

  if (!getSessionWs(sessionId)) {
    // No socket at all for this session — nothing can ever show the widget.
    logMcpRequest(session, 'elicitation/create', 'ok', undefined, Date.now() - reqStart)
    return jsonResponse(jsonRpcResponse(body.id, { action: 'dismiss' }))
  }

  // The request stays open (SSE keepalive) until its card is answered; the
  // answer is this request's result. Typing it into the chat as the next
  // user message would detach it from the question.
  return sseStreamResponse(
    body.id ?? null,
    async () => {
      const interrupted = new AbortController()
      const release = trackForegroundCall(session.id, body.id, () => interrupted.abort(new McpCallInterrupted()))
      try {
        const result = await gatewayElicitation(
          session,
          { ...params, message, requestedSchema },
          AbortSignal.any([c.req.raw.signal, disconnected.signal, interrupted.signal]),
        )
        logMcpRequest(session, 'elicitation/create', 'ok', undefined, Date.now() - reqStart)
        return jsonRpcResponse(body.id, result)
      } catch {
        logMcpRequest(session, 'elicitation/create', 'ok', 'withdrawn', Date.now() - reqStart)
        return jsonRpcResponse(body.id, { action: 'dismiss' })
      } finally {
        release()
      }
    },
    true,
  )
}
