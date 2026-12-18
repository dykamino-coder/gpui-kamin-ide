import { eventBus } from '../events/bus'
import { debugLog } from '../logging'
import { observeMcpCatalog } from '../stats/mcp-catalog'
import { cancelForegroundCalls } from './mcp-foreground-calls'
import { mcpInstructions } from './mcp-instructions'
import { MODERN_MCP, TASK_EXTENSION, record, supportsTasks } from './mcp-modern'
import { answerMcpInitialize } from '@kamin/bridge-contracts/mcp-revisions'
import { logMcpRequest } from './mcp-request'
import type { McpRequestContext } from './mcp-request-context'
import { withResultSize } from './mcp-result-size'
import { advertisedTool, sessionToolCatalog } from './mcp-session-catalog'
import { noteMcpToolsListed } from './mcp-tools-listed'
import { sendToClient } from './session-io'
import { getSessionWs } from './session-ws'
export async function handleServerDiscover(context: McpRequestContext): Promise<Response> {
  const { body, session, reqStart, jsonResponse, jsonRpcResponse } = context

  session.mcpInitialized = true
  session.mcpProtocolVersion = MODERN_MCP
  session.gatewayInstructions = mcpInstructions(supportsTasks(body.params), session.host)
  logMcpRequest(session, body.method, 'ok', undefined, Date.now() - reqStart)
  return jsonResponse(
    jsonRpcResponse(body.id, {
      supportedVersions: [MODERN_MCP],
      capabilities: {
        tools: { listChanged: true },
        resources: {},
        prompts: {},
        extensions: { [TASK_EXTENSION]: {} },
      },
      instructions: session.gatewayInstructions,
    }),
  )
}

export async function handleInitialize(context: McpRequestContext): Promise<Response> {
  const { body, sessionId, session, reqStart, jsonResponse, jsonRpcResponse } = context

  // The engine's requested revision, answered with one this server speaks
  // (the same when it is supported, otherwise the newest), never an echo.
  const requested = record(body.params)?.protocolVersion
  const answered = answerMcpInitialize(requested)
  session.mcpProtocolVersion = answered
  session.mcpRequestedVersion = typeof requested === 'string' ? requested.slice(0, 64) : undefined

  session.mcpInitialized = true
  session.gatewayInstructions = mcpInstructions(supportsTasks(body.params), session.host)
  logMcpRequest(session, 'initialize', 'ok', undefined, Date.now() - reqStart)

  // Notify dashboard that MCP is now initialized
  eventBus.emit('session:updated', {
    sessionId,
    mcpCallCount: session.mcpCallCount,
    mcpInitialized: true,
    mcpLastError: session.mcpLastError,
    lastActivityAt: session.lastActivityAt.toISOString(),
  })

  return jsonResponse(
    jsonRpcResponse(body.id, {
      protocolVersion: answered,
      capabilities: {
        // listChanged: the extension's snapshot pushes are announced on the
        // GET SSE stream (mcp-tool-notify.ts). Resources/prompts have no
        // change producer, so they deliberately do not claim it.
        tools: { listChanged: true },
        resources: {},
        prompts: {},
        elicitation: {},
      },
      serverInfo: {
        name: 'open-claude-bridge-user-tools',
        version: '4.0.0',
      },
      instructions: session.gatewayInstructions,
    }),
  )
}

export async function handleNotificationsInitialized(context: McpRequestContext): Promise<Response> {
  const { body, sessionId, session } = context

  // The CLI gave up on a request (user interrupt, its own timeout): stop the
  // tool call that request is still waiting on (INC-2026-0096).
  if (body.method === 'notifications/cancelled') {
    const cancelledId = record(body.params)?.requestId
    if (typeof cancelledId === 'string' || typeof cancelledId === 'number') {
      const stopped = cancelForegroundCalls(session.id, cancelledId)
      debugLog('MCP request cancelled by CLI', { sessionId, requestId: cancelledId, stopped })
    }
  }
  logMcpRequest(session, body.method, 'ok')
  // Notifications have no id — return 202 Accepted per MCP Streamable HTTP spec
  return new Response(null, {
    status: 202,
    headers: { 'Mcp-Session-Id': sessionId },
  })
}

export async function handleToolsList(context: McpRequestContext): Promise<Response> {
  const { body, session, reqStart, jsonResponse, jsonRpcResponse } = context

  // Built-in MCP_TOOLS, the server-side project session tools
  // (INC-2026-0072) and any external tools registered via WS.
  const catalog = sessionToolCatalog(session)
  const { builtinTools, externalTools } = catalog
  const toolList = catalog.tools.map((tool) => withResultSize(advertisedTool(tool)))
  observeMcpCatalog(session, toolList)

  logMcpRequest(session, 'tools/list', 'ok', undefined, Date.now() - reqStart)
  noteMcpToolsListed(session)
  // The host's start diagnostics: its external tools reached the engine.
  const ws = getSessionWs(session.id)
  if (ws)
    sendToClient(ws, { type: 'mcp:external-tools', stage: 'published', tools: externalTools.map((tool) => tool.name) })
  debugLog('tools/list response', {
    builtinCount: builtinTools.length,
    externalCount: externalTools.length,
    total: toolList.length,
  })
  return jsonResponse(
    jsonRpcResponse(body.id, {
      tools: toolList,
    }),
  )
}
