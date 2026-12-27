// The MCP servers Codex reaches Bridge's one session endpoint by.
//
// Codex defers tool schemas per MCP server, not per tool, and names each tool
// `mcp__<server>__<tool>`. So the tools lazy mode declares up front (config/
// tool-schemas.ts) are served by servers that are never deferred, and every
// other tool by one that may be:
//   - `bridge_interactive`: questions and plan transitions, no deadline;
//   - `bridge`: the core file, shell and session instruction tools;
//   - `bridge_more`: every other tool, the user's MCP tools included.
// The split does not depend on the schema mode, so a tool keeps its name when
// the mode changes. A thread written before the split called every tool on
// `bridge`; such names are still read as the gateway tool they call.
import { INTERACTIVE_TOOLS } from '../pty/interactive-tools'
import { CODEX_CORE_TOOLS } from '../config/tool-schemas'
import { mcpToolNaming } from '../engine/mcp-tool-naming'

export const BRIDGE_MCP_SERVER = 'bridge'
export const BRIDGE_INTERACTIVE_MCP_SERVER = 'bridge_interactive'
export const BRIDGE_MORE_MCP_SERVER = 'bridge_more'
/** Every server, in the order a thread config declares them. */
export const BRIDGE_MCP_SERVERS = [BRIDGE_MCP_SERVER, BRIDGE_MORE_MCP_SERVER, BRIDGE_INTERACTIVE_MCP_SERVER] as const

/** The server that serves `tool`. */
export function codexBridgeServer(tool: string): string {
  if (INTERACTIVE_TOOLS.has(tool)) return BRIDGE_INTERACTIVE_MCP_SERVER
  return CODEX_CORE_TOOLS.has(tool) ? BRIDGE_MCP_SERVER : BRIDGE_MORE_MCP_SERVER
}

const CODEX_NAME = /^mcp__bridge(?:_interactive|_more)?__(.+)$/

export const CODEX_TOOL_NAMING = mcpToolNaming({
  name: (tool) => `mcp__${codexBridgeServer(tool)}__${tool}`,
  tool: (name) => CODEX_NAME.exec(name)?.[1],
  server: BRIDGE_MCP_SERVER,
  family: 'mcp__bridge*__',
})
