// Canonical tools/list schemas of the Bridge MCP catalog, in catalog order.
// Pure data for CLI, server and client consumers; each domain is its own file.
import { toolsForRoute } from './client-tools.js'
import { EXTENSION_TOOLS } from './mcp-tools-extensions.js'
import { FILE_TOOLS, NOTEBOOK_EDIT_TOOL } from './mcp-tools-files.js'
import { LSP_TOOLS } from './mcp-tools-lsp.js'
import { CHAT_TOOLS, PREVIEW_TOOLS, WEB_WORKTREE_TOOLS } from './mcp-tools-session.js'
import { SHELL_TOOLS } from './mcp-tools-shell.js'

export { readToolDescription } from './mcp-tools-files.js'
export { READ_ONLY } from './mcp-tool-annotations.js'
export { POWERSHELL_GUIDANCE } from './mcp-tools-shell.js'

export const MCP_TOOLS = [
  ...PREVIEW_TOOLS,
  ...FILE_TOOLS,
  ...SHELL_TOOLS,
  NOTEBOOK_EDIT_TOOL,
  ...WEB_WORKTREE_TOOLS,
  ...CHAT_TOOLS,
  ...LSP_TOOLS,
  ...EXTENSION_TOOLS,
]

/** Names of every tool we advertise via tools/list. Derived from MCP_TOOLS so
 *  there's only one source of truth — when you add a tool to MCP_TOOLS it
 *  automatically appears here, and `getDisallowedBuiltinTools()` (session-env.ts)
 *  picks it up to deny the matching CLI native (so the model uses our MCP
 *  version instead of the CLI's own implementation). */
export const MCP_TOOL_NAMES: readonly string[] = MCP_TOOLS.map((t) => t.name)

/** Bridge MCP tools with no native counterpart: denying their names blocks
 *  nothing, and Claude Code (2.1.304+) prints "Deny rule X matches no tool ·
 *  check for typos" for each one at startup. Only names that shadow a native
 *  tool are denied. */
export const BRIDGE_ONLY_MCP_TOOLS: ReadonlySet<string> = new Set(toolsForRoute('bridge'))

/** Bridge tools that replace the native tool of the same name. */
export const NATIVE_REPLACED_TOOL_NAMES: readonly string[] = MCP_TOOL_NAMES.filter(
  (name) => !BRIDGE_ONLY_MCP_TOOLS.has(name),
)
