// KaminIDE's tools for every tab: the MCP executor (loaded on the first call),
// the user's deny rules, the shared tool catalog and the shell output tail.
import type { McpToolsPort } from '@kamin/bridge-client/host'
import { mcpDiagnostic } from '@kamin/bridge-client/node'
import { isCatalogRelay, unavailableClientTool } from '@kamin/bridge-host/main/mcp/host-declaration'
import { OutputTail, PREVIEW_LIMIT } from '@kamin/bridge-host/main/mcp/tools/shell-output-tail'
import { findMatchingUserDenyRule } from '@kamin/bridge-host/main/mcp/user-deny-rules'

export const hostTools: McpToolsPort = {
  catalogRelay: isCatalogRelay,
  denyRule: findMatchingUserDenyRule,
  unavailable: unavailableClientTool,
  executor: async () => {
    const { executeTool } = await import('../mcp/executor')
    return (toolName, input, options) => executeTool(toolName, input, options as Parameters<typeof executeTool>[2])
  },
  outputTail: () => new OutputTail(PREVIEW_LIMIT),
  diagnostic: mcpDiagnostic,
}