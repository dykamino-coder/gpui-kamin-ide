// ============================================================================
// Codex configuration owned by Bridge.
//
// Two scopes, one structured model:
//   - process (per user): the lockdown. Rendered both as `-c key=value`
//     overrides of the user's app-server (CLI overrides have the highest
//     precedence, so neither the user layer nor a project `.codex/config.toml`
//     can re-enable a built-in tool) and as `$CODEX_HOME/config.toml`, so any
//     codex subcommand run against that home (login, debug) is equally locked.
//   - thread (per Bridge session): the Bridge MCP endpoint, passed as the
//     `config` of thread/start|resume. One app-server serves all threads of a
//     user, and each thread connects to its own `/mcp/<endpoint>` with its own
//     bearer header. Verified with 0.160.1: threads reach their own endpoints,
//     and the header is not written to CODEX_HOME (rollouts, sqlite, config).
//
// Provider image generation and web search are available alongside Bridge MCP.
// Local view_image, shell and exec stay off. Subagents follow each model's
// catalog capability. The patched model catalog removes apply_patch (model-catalog.ts).
// ============================================================================

import { INTERACTIVE_TOOLS } from '../pty/interactive-tools'
import { MCP_TOOL_TIMEOUT_MS } from '../pty/mcp-call-timeout'
import { AUTO_COMPACT_TARGET_TOKENS } from '@kamin/bridge-contracts/auto-compact'
import { CODEX_CORE_TOOLS, codexBridgeDeferral, type ToolSchemaMode } from '../config/tool-schemas'
import { BRIDGE_INTERACTIVE_MCP_SERVER, BRIDGE_MCP_SERVER, BRIDGE_MORE_MCP_SERVER } from './bridge-servers'
import { isRecord } from '@kamin/bridge-contracts/is-record'

export type TomlScalar = string | number | boolean
export type TomlValue = TomlScalar | TomlValue[] | TomlTable
export interface TomlTable {
  [key: string]: TomlValue | undefined
}

/** Features that would give the model a tool besides Bridge MCP, or a side channel. */
export const CODEX_DISABLED_FEATURES = [
  'shell_tool',
  'unified_exec',
  'view_image',
  'goals',
  'apps',
  'plugins',
  'browser_use',
  'computer_use',
  // Subagents are on through `agents.enabled` (codexLockdownConfig); each
  // model's catalog `multi_agent_version` picks its runtime. An enabled
  // `multi_agent_v2` would force v2 onto every model, so it is pinned off.
  // `multi_agent` itself is deprecated since 0.168 and left at its default.
  'multi_agent_v2',
  'memories',
  'hooks',
  'tool_suggest',
  'skill_search',
] as const

/** Features Bridge turns on. `mcp_tool_list_changed` (0.177.3: "under
 *  development", off by default) makes a thread re-read an MCP server's tools
 *  when the server sends `notifications/tools/list_changed` on its event
 *  stream, as Bridge does when a session's catalog changes (mcp-tool-notify.ts);
 *  without it the thread keeps the list it read at start
 *  (tool-list-change.codex.test.ts). */
export const CODEX_ENABLED_FEATURES = ['image_generation', 'mcp_tool_list_changed'] as const

/**
 * Codex's MCP deadline (default 300 s) is per server, not per tool. Bridge
 * enforces its own per-tool deadlines (2 min, heavy tools 30 min, the user's
 * MCP server tools 31 min — see `mcpCallTimeoutMs`) and stops them while a
 * permission card waits for the person, which codex cannot see. So the codex one
 * is only a backstop, the same as for the other engines.
 */
export const BRIDGE_MCP_TOOL_TIMEOUT_SEC = MCP_TOOL_TIMEOUT_MS / 1000
/**
 * Tools that wait for the user have no Bridge deadline. Codex has no
 * "unbounded", so they live on a second server pointed at the same endpoint
 * with a 30-day timeout instead of stretching every tool to that.
 */
export const BRIDGE_INTERACTIVE_TOOL_TIMEOUT_SEC = 30 * 24 * 3_600

export interface CodexLockdownOptions {
  /** Absolute path of the patched model catalog. */
  catalogPath: string
  /**
   * Provider-side web search, on by default like Claude's WebSearch (owner
   * decision). It runs at OpenAI and reaches nothing on the server or client.
   */
  webSearch?: 'live' | 'cached' | 'disabled'
}

export function codexLockdownConfig(options: CodexLockdownOptions): TomlTable {
  return {
    web_search: options.webSearch ?? 'live',
    model_catalog_json: options.catalogPath,
    // Bridge's compaction policy (auto-compact.ts); codex caps it at 90 % of a smaller window.
    model_auto_compact_token_limit: AUTO_COMPACT_TARGET_TOKENS,
    // The under-development features below are Bridge's choice: Codex's warning about them is not the person's.
    suppress_unstable_features_warning: true,
    features: {
      ...Object.fromEntries(CODEX_DISABLED_FEATURES.map((name) => [name, false])),
      ...Object.fromEntries(CODEX_ENABLED_FEATURES.map((name) => [name, true])),
    },
    agents: { enabled: true },
  }
}

/** Per-user file: lockdown plus file-based credential storage for the container. */
export function codexUserConfig(options: CodexLockdownOptions): TomlTable {
  return { cli_auth_credentials_store: 'file', ...codexLockdownConfig(options) }
}

export interface BridgeMcpOptions {
  /** `http://127.0.0.1:<port>/mcp/<endpointId>` — the existing Bridge MCP route. */
  url: string
  /** Per-session MCP bearer token (lives only in the thread request, never on disk). */
  token: string
  toolTimeoutSec?: number
  interactiveTools?: Iterable<string>
  /** Whether the `bridge_more` server's tools may be deferred (config/tool-schemas.ts). */
  schemas?: ToolSchemaMode
}

/** `config` for thread/start|resume: the session's Bridge MCP endpoint, as the
 *  servers of codex/bridge-servers.ts. */
export function bridgeMcpThreadConfig(options: BridgeMcpOptions): TomlTable {
  const interactive = [...(options.interactiveTools ?? INTERACTIVE_TOOLS)]
  const core = [...CODEX_CORE_TOOLS].filter((tool) => !interactive.includes(tool))
  // Every server reaches the same endpoint; all but the first name themselves so
  // each keeps its own tools/list_changed stream (mcp-tool-notify.ts).
  const client = (name: string) => `${options.url}${options.url.includes('?') ? '&' : '?'}client=${name}`
  const server = (timeout: number, url = options.url): TomlTable => ({
    url,
    http_headers: { Authorization: `Bearer ${options.token}` },
    // Bridge already asks the user on the client host; a codex approval would
    // hit approval_policy=never and fail every call.
    default_tools_approval_mode: 'approve',
    tool_timeout_sec: timeout,
    required: true,
  })
  return {
    mcp_servers: {
      // The core file and shell tools, up front in every mode.
      [BRIDGE_MCP_SERVER]: {
        ...server(options.toolTimeoutSec ?? BRIDGE_MCP_TOOL_TIMEOUT_SEC),
        omit_tools_from: ['deferred'],
        enabled_tools: core,
      },
      // Every other tool, the user's MCP tools included: found on demand in lazy mode.
      [BRIDGE_MORE_MCP_SERVER]: {
        ...server(options.toolTimeoutSec ?? BRIDGE_MCP_TOOL_TIMEOUT_SEC, client('more')),
        disabled_tools: [...interactive, ...core],
        ...codexBridgeDeferral(options.schemas),
      },
      [BRIDGE_INTERACTIVE_MCP_SERVER]: {
        ...server(BRIDGE_INTERACTIVE_TOOL_TIMEOUT_SEC, client('interactive')),
        // Questions and plan transitions must be immediately available. For
        // ordinary tools let Codex use tool_search or code mode's ALL_TOOLS.
        omit_tools_from: ['deferred'],
        enabled_tools: interactive,
        // The endpoint may not offer any interactive tool (e.g. a host without UI).
        required: false,
      },
    },
  }
}
/** Deep merge; later tables win on scalar conflicts. */
export function mergeTables(...tables: TomlTable[]): TomlTable {
  const out: TomlTable = {}
  for (const table of tables) {
    for (const [key, value] of Object.entries(table)) {
      if (value === undefined) continue
      const prev = out[key]
      out[key] = isTable(prev) && isTable(value) ? mergeTables(prev, value) : value
    }
  }
  return out
}

function isTable(value: TomlValue | undefined): value is TomlTable {
  return isRecord(value)
}

const BARE_KEY = /^[A-Za-z0-9_-]+$/

function renderKey(key: string): string {
  return BARE_KEY.test(key) ? key : renderString(key)
}

function renderString(value: string): string {
  let out = '"'
  for (const ch of value) {
    const code = ch.codePointAt(0)!
    if (ch === '"') out += '\\"'
    else if (ch === '\\') out += '\\\\'
    else if (ch === '\n') out += '\\n'
    else if (ch === '\r') out += '\\r'
    else if (ch === '\t') out += '\\t'
    else if (code < 0x20 || code === 0x7f) out += `\\u${code.toString(16).padStart(4, '0')}`
    else out += ch
  }
  return out + '"'
}

export function renderValue(value: TomlValue): string {
  if (typeof value === 'string') return renderString(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('TOML numbers must be finite')
    return String(value)
  }
  if (Array.isArray(value)) return `[${value.map(renderValue).join(', ')}]`
  const entries = Object.entries(value).filter(([, v]) => v !== undefined) as Array<[string, TomlValue]>
  return `{ ${entries.map(([k, v]) => `${renderKey(k)} = ${renderValue(v)}`).join(', ')} }`
}

/** Standard TOML document: scalars first, then `[a.b]` tables depth-first. */
export function renderToml(table: TomlTable): string {
  const lines: string[] = []
  const walk = (node: TomlTable, path: string[]) => {
    const entries = Object.entries(node).filter(([, v]) => v !== undefined) as Array<[string, TomlValue]>
    const scalars = entries.filter(([, v]) => !isTable(v))
    const tables = entries.filter(([, v]) => isTable(v)) as Array<[string, TomlTable]>
    if (path.length && (scalars.length || !tables.length)) {
      if (lines.length) lines.push('')
      lines.push(`[${path.map(renderKey).join('.')}]`)
    }
    for (const [key, value] of scalars) lines.push(`${renderKey(key)} = ${renderValue(value)}`)
    for (const [key, value] of tables) walk(value, [...path, key])
  }
  walk(table, [])
  return lines.join('\n') + '\n'
}

/**
 * `-c` arguments, one per leaf, in the order the model lists them. Codex
 * splits the override path on `.` without TOML key quoting, so only bare keys
 * are representable; anything else is a programming error, not user input.
 */
export function toConfigOverrides(table: TomlTable): string[] {
  const args: string[] = []
  const walk = (node: TomlTable, path: string[]) => {
    for (const [key, value] of Object.entries(node)) {
      if (value === undefined) continue
      if (!BARE_KEY.test(key)) throw new Error(`Config key ${JSON.stringify(key)} cannot be passed as -c`)
      if (isTable(value)) walk(value, [...path, key])
      else args.push('-c', `${[...path, key].join('.')}=${renderValue(value)}`)
    }
  }
  walk(table, [])
  return args
}
