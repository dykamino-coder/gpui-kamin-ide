import { debugLog } from '../logging'
import type { PtySession } from '../types/pty'
import type { McpPhases } from './mcp-trace'
import { countMcpOutcome } from './tool-schema-counters'
const MCP_LOG_MAX = 50

export function logMcpRequest(
  session: PtySession,
  method: string,
  status: 'ok' | 'error',
  error?: string,
  durationMs?: number,
  stickyError = true,
  phases?: McpPhases,
): void {
  countMcpOutcome(session, method, status, error)
  session.mcpLog.push({
    ts: Date.now(),
    method,
    status,
    error,
    durationMs,
    ...(phases ? { phases } : {}),
    // The revision the engine negotiated (and, on initialize, what it asked for).
    ...(session.mcpProtocolVersion ? { protocolVersion: session.mcpProtocolVersion } : {}),
    ...(method === 'initialize' && session.mcpRequestedVersion
      ? { requestedVersion: session.mcpRequestedVersion }
      : {}),
  })
  if (phases) debugLog('MCP tool call phases', { sessionId: session.id, method, durationMs, ...phases })
  if (session.mcpLog.length > MCP_LOG_MAX) {
    session.mcpLog = session.mcpLog.slice(-MCP_LOG_MAX)
  }
  if (status === 'error' && error && stickyError) {
    session.mcpLastError = error
  }
}

interface JsonRpcEnvelope {
  jsonrpc: '2.0'
  id?: string | number
}

export interface InitializeRequest extends JsonRpcEnvelope {
  method: 'initialize'
  params?: {
    protocolVersion?: string
    capabilities?: Record<string, unknown>
    clientInfo?: { name?: string; version?: string }
  }
}

export interface ToolsListRequest extends JsonRpcEnvelope {
  method: 'tools/list'
  params?: { cursor?: string }
}

export interface ToolsCallRequest extends JsonRpcEnvelope {
  method: 'tools/call'
  params?: {
    name: string
    arguments?: Record<string, unknown>
    _meta?: { progressToken?: unknown }
  }
}

export interface ResourcesListRequest extends JsonRpcEnvelope {
  method: 'resources/list'
  params?: { cursor?: string }
}

export interface ResourcesReadRequest extends JsonRpcEnvelope {
  method: 'resources/read'
  params?: { uri: string }
}

export interface PromptsListRequest extends JsonRpcEnvelope {
  method: 'prompts/list'
  params?: { cursor?: string }
}

export interface PromptsGetRequest extends JsonRpcEnvelope {
  method: 'prompts/get'
  params?: { name: string; arguments?: Record<string, unknown> }
}

export interface NotificationRequest extends JsonRpcEnvelope {
  method: `notifications/${string}`
  params?: Record<string, unknown>
}

export interface UnknownRequest extends JsonRpcEnvelope {
  method: string
  params?: Record<string, unknown>
}

export type JsonRpcRequest =
  | InitializeRequest
  | ToolsListRequest
  | ToolsCallRequest
  | ResourcesListRequest
  | ResourcesReadRequest
  | PromptsListRequest
  | PromptsGetRequest
  | NotificationRequest
  | UnknownRequest

export function jsonRpcError(
  id: string | number | undefined,
  code: number,
  message: string,
  data?: Record<string, unknown>,
) {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(data ? { data } : {}) },
  }
}
