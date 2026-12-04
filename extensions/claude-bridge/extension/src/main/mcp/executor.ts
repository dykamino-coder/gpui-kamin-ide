// MCP Tool Executor — dispatches tool calls to appropriate handlers

import { toolRegistry, type McpResult } from './tool-registry'
import { errorResult } from './tool-result'

// External MCP server manager (set by main process after creation)
let externalManager: {
  hasExternalTool(name: string): boolean
  callTool(name: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<McpResult>
  readCatalogResource(uri: string, templateServerId?: string): Promise<unknown>
  getCatalogPrompt(name: string, args?: Record<string, unknown>): Promise<unknown>
} | null = null

export function setExternalMcpManager(manager: typeof externalManager): void {
  externalManager = manager
}

/**
 * Execute an MCP tool by name with the given input parameters.
 *
 * Returns an MCP-formatted result with content array.
 * Never throws — failures carry isError and a readable reason.
 *
 * Priority: built-in tools > external MCP servers
 */
export interface ToolCallContext {
  /** Source tab that issued this MCP call. Used to route UI widgets back to the right chat. */
  tabId?: string | null
  /** Cancellation requested by the owning MCP task or session. */
  signal?: AbortSignal
  /** Explicit server deadline for a background MCP task, outside model input. */
  taskDeadlineMs?: number
  /** Session working directory supplied by the connection, never model input. */
  cwd?: string
  shellOwner?: string
  onOutput?: (chunk: string) => void
}

export async function executeTool(
  toolName: string,
  input: Record<string, unknown>,
  context?: ToolCallContext,
): Promise<McpResult> {
  try {
    if (toolName === '__bridge_mcp_resource_read') {
      if (!externalManager || typeof input.uri !== 'string')
        throw new Error('External MCP resource bridge is unavailable')
      const templateServerId = typeof input.serverId === 'string' ? input.serverId : undefined
      return (await externalManager.readCatalogResource(input.uri, templateServerId)) as McpResult
    }
    if (toolName === '__bridge_mcp_prompt_get') {
      if (!externalManager || typeof input.name !== 'string') throw new Error('External MCP prompt bridge is unavailable')
      return (await externalManager.getCatalogPrompt(
        input.name,
        input.arguments as Record<string, unknown> | undefined,
      )) as McpResult
    }
    // 1. Check built-in tool registry
    const handler = toolRegistry.get(toolName)

    if (handler) return await handler(input, context)

    // 2. Check external MCP servers
    if (externalManager?.hasExternalTool(toolName)) {
      return await externalManager.callTool(toolName, input, context?.signal)
    }

    // 3. Unknown tool
    throw new Error(`Unknown or unsupported tool "${toolName}"`)
  } catch (error) {
    return errorResult(`Error executing tool "${toolName}": ${error instanceof Error ? error.message : String(error)}`)
  }
}
