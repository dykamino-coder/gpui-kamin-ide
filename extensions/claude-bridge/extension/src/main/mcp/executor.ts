// MCP Tool Executor — dispatches tool calls to appropriate handlers

import { unavailableClientTool } from '@kamin/bridge-contracts/client-tools'
import { toolRegistry, type McpResult } from './tool-registry'
import type { ToolCallContext } from '@kamin/bridge-host/main/mcp/tool-context'
export type { ToolCallContext } from '@kamin/bridge-host/main/mcp/tool-context'
import type { McpServerManager } from './manager'
import { errorResult } from '@kamin/bridge-host/main/mcp/tool-result'
import { trackToolCall } from '@kamin/bridge-host/main/mcp/elicitation-callers'

// External MCP server manager (set by main process after creation)
let externalManager: Pick<McpServerManager, 'hasExternalTool' | 'callTool' | 'readCatalogResource' | 'getCatalogPrompt'> | null = null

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
export async function executeTool(
  toolName: string,
  input: Record<string, unknown>,
  context?: ToolCallContext,
): Promise<McpResult> {
  try {
    context?.signal?.throwIfAborted()
    if (toolName === '__bridge_mcp_resource_read') {
      if (!externalManager || typeof input.uri !== 'string')
        throw new Error('External MCP resource bridge is unavailable')
      const templateServerId = typeof input.serverId === 'string' ? input.serverId : undefined
      return (await externalManager.readCatalogResource(input.uri, templateServerId, context?.signal)) as McpResult
    }
    if (toolName === '__bridge_mcp_prompt_get') {
      if (!externalManager || typeof input.name !== 'string') throw new Error('External MCP prompt bridge is unavailable')
      return (await externalManager.getCatalogPrompt(
        input.name,
        input.arguments as Record<string, unknown> | undefined, context?.signal,
      )) as McpResult
    }
    // 1. Check built-in tool registry
    const handler = toolRegistry.get(toolName)

    if (handler) {
      const unavailable = unavailableClientTool(toolName, context?.availableTools)
      if (unavailable) return errorResult(unavailable)
      return await handler(input, context)
    }

    // 2. Check external MCP servers
    // The chat's call is recorded while it runs: a question its server asks
    // meanwhile is that chat's (elicitation-callers.ts).
    if (externalManager?.hasExternalTool(toolName)) {
      const end = trackToolCall(toolName, context?.tabId)
      try {
        return await externalManager.callTool(toolName, input, context?.signal, context?.onProgress)
      } finally {
        end()
      }
    }

    // 3. Unknown tool
    throw new Error(`Unknown or unsupported tool "${toolName}"`)
  } catch (error) {
    return errorResult(`Error executing tool "${toolName}": ${error instanceof Error ? error.message : String(error)}`)
  }
}
