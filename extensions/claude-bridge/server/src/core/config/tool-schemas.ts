// How the session's tool schemas reach each engine (owner plan task 6).
// `lazy` (the default): the engines declare one set up front (upFrontTool),
// including file and shell tools, tools named in the session instructions,
// and interactive tools. The gateway only offers skills and plan tools to
// engines that need them. Everything else is found on demand: Claude tool
// search, Codex tool_search, Antigravity on-demand schema files. Codex defers
// per MCP server, not per tool, so the up-front set has its own servers there
// (codex/bridge-servers.ts). `eager`: every schema is
// declared up front. The tool list is the same in both modes
// (mcp-session-catalog.ts); only when the engine sees each schema differs.
//   BRIDGE_TOOL_SCHEMAS=lazy|eager, read once when the server starts.
import type { TomlTable } from '../codex/config-toml'
import { SUBAGENT_PROGRESS, WORKSPACE_SKILLS_GUIDANCE } from '../pty/session-tool-guidance'
import { CODEX_DIRECT_CALLS } from '../pty/runtime-settings-context'
import { INTERACTIVE_TOOLS } from '../pty/interactive-tools'

/** Used by nearly every coding turn, so on demand they cost each chat a search
 *  step: on Claude 19.12, +2.7 s to the first shell call and +11 % cost. */
export const CORE_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Write',
  'Edit',
  'Glob',
  'Grep',
  'Bash',
  'PowerShell',
  ...SUBAGENT_PROGRESS.tools,
])

/** Claude supplies skills natively. Codex also gives examples of direct calls. */
export const CODEX_CORE_TOOLS: ReadonlySet<string> = new Set([
  ...CORE_TOOLS,
  ...WORKSPACE_SKILLS_GUIDANCE.tools,
  ...CODEX_DIRECT_CALLS.map(([name]) => name),
])

/** Whether lazy mode declares this tool's schema up front, on every engine. */
export function upFrontTool(name: string): boolean {
  return CORE_TOOLS.has(name) || INTERACTIVE_TOOLS.has(name)
}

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

/** Codex: the tools outside the up-front set (the `bridge_more` server) leave
 *  the deferred set too. */
export function codexBridgeDeferral(mode: ToolSchemaMode = TOOL_SCHEMA_MODE): TomlTable {
  return mode === 'eager' ? { omit_tools_from: ['deferred'] } : {}
}

/** Antigravity: every tool `eager` in mcp_config.json, none on demand. */
export function antigravityAllEager(mode: ToolSchemaMode = TOOL_SCHEMA_MODE): boolean {
  return mode === 'eager'
}
