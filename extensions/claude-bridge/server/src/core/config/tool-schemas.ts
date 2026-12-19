// How the session's tool schemas reach each engine, the switch of the owner
// plan's task 6 A/B. `lazy` (the default, the behaviour before the switch):
// interactive tools are declared up front and the rest are found on demand
// (Claude tool search, Codex tool_search, Antigravity on-demand schema files).
// `eager`: every schema is declared up front. The tool list is the same in both
// modes (mcp-session-catalog.ts); only when the engine sees each schema differs.
//   BRIDGE_TOOL_SCHEMAS=lazy|eager, read once when the server starts.
import type { TomlTable } from '../codex/config-toml'

export type ToolSchemaMode = 'lazy' | 'eager'

export function readToolSchemaMode(value: string | undefined): ToolSchemaMode {
  if (value === undefined || value === '' || value === 'lazy') return 'lazy'
  if (value === 'eager') return 'eager'
  throw new Error(`BRIDGE_TOOL_SCHEMAS must be "lazy" or "eager", not "${value}"`)
}

export const TOOL_SCHEMA_MODE: ToolSchemaMode = readToolSchemaMode(process.env.BRIDGE_TOOL_SCHEMAS)

/** Claude: the CLI's own switch; `false` turns tool search off, so every MCP
 *  schema is in the first request. Lazy leaves the CLI default. */
export function claudeToolSchemaEnv(mode: ToolSchemaMode = TOOL_SCHEMA_MODE): Record<string, string> {
  return mode === 'eager' ? { ENABLE_TOOL_SEARCH: 'false' } : {}
}

/** Codex: the `bridge` MCP server's tools leave the deferred set, as the
 *  interactive server's always do. */
export function codexBridgeDeferral(mode: ToolSchemaMode = TOOL_SCHEMA_MODE): TomlTable {
  return mode === 'eager' ? { omit_tools_from: ['deferred'] } : {}
}

/** Antigravity: every tool `eager` in mcp_config.json, none on demand. */
export function antigravityAllEager(mode: ToolSchemaMode = TOOL_SCHEMA_MODE): boolean {
  return mode === 'eager'
}
