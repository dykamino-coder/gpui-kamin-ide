// ============================================================================
// MCP HTTP Handler — receives JSON-RPC from an engine CLI, routes to client host
// ============================================================================
//
// The CLI is started with settings that point its MCP server to
//   http://localhost:3456/mcp/<sessionId>
// The Streamable HTTP transport: a request (with id) gets a JSON-RPC response,
// a notification (without id) 202 Accepted.
import type { Context } from 'hono'
import { debugLog, warnLog } from '../logging'
import { authorizedSession } from './mcp-http-auth'
import {
  handleInitialize,
  handleNotificationsInitialized,
  handleServerDiscover,
  handleToolsList,
} from './mcp-methods-catalog'
import {
  handlePromptsGet,
  handlePromptsList,
  handleResourcesList,
  handleResourcesRead,
  handleResourcesTemplatesList,
} from './mcp-methods-data'
import { handleElicitationCreate } from './mcp-methods-elicitation'
import { handleSubscriptionsListen, handleTasksGet } from './mcp-methods-tasks'
import { MODERN_MCP, modernRequest } from './mcp-modern'
import { jsonRpcError, logMcpRequest, type JsonRpcRequest } from './mcp-request'
import { mcpRequestContext, type McpRequestContext } from './mcp-request-context'
import { openToolNotificationStream } from './mcp-tool-notify'
import { handleToolsCall } from './mcp-tools-call'
import { getSession } from './session-manager'
import { recordOf } from '@kamin/bridge-contracts/is-record'

const METHODS: Record<string, (context: McpRequestContext) => Promise<Response>> = {
  'server/discover': handleServerDiscover,
  'tasks/get': handleTasksGet,
  'tasks/cancel': handleTasksGet,
  'tasks/update': handleTasksGet,
  'subscriptions/listen': handleSubscriptionsListen,
  initialize: handleInitialize,
  'notifications/initialized': handleNotificationsInitialized,
  'notifications/cancelled': handleNotificationsInitialized,
  'tools/list': handleToolsList,
  'elicitation/create': handleElicitationCreate,
  'resources/list': handleResourcesList,
  'resources/templates/list': handleResourcesTemplatesList,
  'resources/read': handleResourcesRead,
  'prompts/list': handlePromptsList,
  'prompts/get': handlePromptsGet,
  'tools/call': handleToolsCall,
}

/** POST /mcp/:sessionId */
export async function handleMcpRequest(c: Context): Promise<Response> {
  const session = authorizedSession(c, 'MCP auth failed')
  if (session instanceof Response) return session

  let body: JsonRpcRequest
  try {
    body = await c.req.json()
  } catch {
    return c.json(jsonRpcError(undefined, -32700, 'Parse error'), 400)
  }
  if (
    !recordOf(body) ||
    body.jsonrpc !== '2.0' ||
    typeof body.method !== 'string' ||
    (body.id !== undefined && typeof body.id !== 'string' && typeof body.id !== 'number')
  )
    return c.json(jsonRpcError(undefined, -32600, 'Invalid request'), 400)
  const { id, method } = body
  const { modern, error } = modernRequest(body, (name) => c.req.header(name), session)
  if (error) return c.json({ jsonrpc: '2.0', id, error }, 400)
  if (modern && id === undefined && !method.startsWith('notifications/'))
    return c.json(jsonRpcError(undefined, -32600, 'Request id required'), 400)
  debugLog('MCP request', { sessionId: session.id, method, id })

  const context = mcpRequestContext(c, body, session, modern)
  const handler = Object.hasOwn(METHODS, method) ? METHODS[method] : undefined
  if (handler) return handler(context)
  if (id === undefined) {
    debugLog('Unknown MCP notification', { method })
    logMcpRequest(session, method, 'ok')
    return new Response(null, { status: 202, headers: { 'Mcp-Session-Id': session.id } })
  }
  warnLog('Unknown MCP method', { method })
  logMcpRequest(session, method, 'error', `Method not found: ${method}`)
  return context.jsonResponse(jsonRpcError(id, -32601, `Method not found: ${method}`), modern ? 404 : 400)
}

/**
 * Handle MCP GET request — server→client SSE stream (Streamable HTTP spec).
 * Claude CLI opens it after `notifications/initialized`; Bridge uses it only
 * for `notifications/tools/list_changed`. Same per-session bearer as POST, no
 * stream for a missing/tearing-down session, and one stream per session.
 */
export function handleMcpGet(c: Context): Response {
  if (c.req.header('MCP-Protocol-Version') === MODERN_MCP) return new Response(null, { status: 405 })
  if (!(c.req.header('accept') ?? '').includes('text/event-stream')) {
    return new Response(null, {
      status: 405,
      statusText: 'Method Not Allowed',
      headers: { 'Mcp-Session-Id': c.req.param('sessionId') ?? '' },
    })
  }
  const session = authorizedSession(c, 'MCP stream auth failed')
  if (session instanceof Response) return session
  // Which MCP client of the session listens: each has its own stream (mcp-tool-notify.ts).
  const client = /^[a-z]{1,32}$/.exec(c.req.query('client') ?? '')?.[0] ?? ''
  const live = () => getSession(session.id) === session && !session.teardown
  return openToolNotificationStream(session.id, live, c.req.raw.signal, undefined, client)
}

/** Session termination (Streamable HTTP spec): acknowledged, the CLI's exit ends the session. */
export function handleMcpDelete(): Response {
  return new Response(null, { status: 200 })
}
