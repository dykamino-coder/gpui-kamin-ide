// Type definitions for the bridge hook system.
// Mirror the current Claude Code hook schema (5 handler types) and add the
// bridge-emit custom events. Keep this list in sync with the official hooks
// reference and the webview editor.

export const CLI_HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'Notification',
  'UserPromptSubmit',
  'UserPromptExpansion',
  'SessionStart',
  'SessionEnd',
  'Stop',
  'StopFailure',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'PostCompact',
  'PermissionRequest',
  'PermissionDenied',
  'MessageDisplay',
  'Elicitation',
  'ElicitationResult',
  'TaskCreated',
  'TaskCompleted',
  'TeammateIdle',
  'Setup',
  'DirectoryAdded',
  'InstructionsLoaded',
  'ConfigChange',
  'CwdChanged',
  'FileChanged',
  'WorktreeCreate',
  'WorktreeRemove',
] as const
export type CliHookEvent = (typeof CLI_HOOK_EVENTS)[number]

export const BRIDGE_HOOK_EVENTS = [
  'BridgeReconnect',
  'MicAudioDetected',
  'ConnectorStatusChanged',
  'AutoUpdateAvailable',
  'PluginInstalled',
  'PluginUninstalled',
  'MarketplaceUpdated',
] as const
export type BridgeHookEvent = (typeof BRIDGE_HOOK_EVENTS)[number]
export type HookEvent = CliHookEvent | BridgeHookEvent

export type HookHost = 'auto' | 'local' | 'server' | 'http'
export type HookType = 'command' | 'prompt' | 'agent' | 'http' | 'mcp_tool'

/** Single hook handler config. Subset of Claude Code's HookCommandSchema +
 *  our `host:` annotation. */
export interface BashCommandHook {
  type: 'command'
  command: string
  args?: string[]
  if?: string
  shell?: 'bash' | 'powershell' | 'sh' | 'zsh'
  timeout?: number
  statusMessage?: string
  once?: boolean
  async?: boolean
  asyncRewake?: boolean
  /** Where to physically execute. 'auto' = bridge picks default. Default 'auto'. */
  host?: HookHost
}
export interface PromptHook {
  type: 'prompt'
  prompt: string
  if?: string
  timeout?: number
  model?: string
  statusMessage?: string
  once?: boolean
}
export interface AgentHook {
  type: 'agent'
  prompt: string
  if?: string
  timeout?: number
  model?: string
  statusMessage?: string
  once?: boolean
}
export interface HttpHookHandler {
  type: 'http'
  url: string
  if?: string
  timeout?: number
  headers?: Record<string, string>
  allowedEnvVars?: string[]
  statusMessage?: string
  once?: boolean
}
export interface McpToolHook {
  type: 'mcp_tool'
  server: string
  tool: string
  input?: Record<string, unknown>
  if?: string
  timeout?: number
  statusMessage?: string
  once?: boolean
}
export type HookHandler = BashCommandHook | PromptHook | AgentHook | HttpHookHandler | McpToolHook

export interface HookMatcher {
  matcher?: string
  hooks: HookHandler[]
}

/** settings.json:hooks shape — partial record, only events with hooks present. */
export type HookSettings = Partial<Record<HookEvent, HookMatcher[]>>

/** What we register in the per-session registry. The `id` is the route token
 *  inserted into the proxy URL so an incoming webhook can be matched back to
 *  its original handler. */
export interface RegisteredHook {
  /** Trusted admission result; never taken from user JSON. */
  blockedReason?: string
  /** Executed at an observed Bridge lifecycle boundary, not by the CLI. */
  bridgeHook?: true
  antigravityHook?: true
  /** The host verifies this scoped declaration before executing it for Codex. */
  codexToolHook?: true
  id: string // uuid, unique per (session, event, handler) tuple
  sessionId: string
  event: HookEvent
  matcher?: string
  handler: HookHandler
  source: HookSource
  effectiveHost: 'local' | 'server' | 'http' // resolved from handler.host + defaults
  /** Native argument condition, evaluated before executing the relayed hook. */
  serverCondition?: { tool: string; content: string }
}

export type HookSource =
  // `client` marks settings uploaded by the client's sync: their commands
  // name programs and files of the client host, not of the container.
  | { kind: 'user'; client?: true }
  | { kind: 'project'; projectPath: string; client?: true }
  | { kind: 'plugin'; pluginId: string; manifestPath: string }
  | { kind: 'library'; templateId: string }
  | { kind: 'bridge' } // bridge-emit defaults

/** What an incoming webhook from CLI carries (per Claude Code hook input
 *  spec — the JSON written to hook's stdin OR posted as JSON body for http
 *  hooks). Mirrors src/entrypoints/sdk/coreSchemas.ts:BaseHookInputSchema +
 *  event-specific extensions. Optional fields per-event:
 *
 *   - PreToolUse / PostToolUse / PostToolUseFailure / PermissionDenied:
 *     tool_name, tool_input, tool_use_id; PostToolUse also tool_response
 *   - Notification:           message, title?, notification_type
 *   - UserPromptSubmit:       prompt
 *   - SessionStart:           source ∈ {startup, resume, clear, compact}
 *   - Setup:                  trigger ∈ {init, maintenance}
 *   - Stop:                   stop_hook_active, last_assistant_message?
 *   - StopFailure:            error, error_details?, last_assistant_message?
 *   - SubagentStart:          agent_id, agent_type
 *   - SubagentStop:           stop_hook_active, agent_id, agent_transcript_path,
 *                             agent_type, last_assistant_message?
 *   - PreCompact / PostCompact: trigger ∈ {manual, auto}, custom_instructions / compact_summary
 *   - WorktreeCreate / Remove: path
 *   - FileChanged:            path, change_type
 *   - CwdChanged:             new_cwd, previous_cwd
 *   - TaskCreated / Completed: task_id, task_subject, task_status
 *   - Elicitation*:           request_id, schema, response?
 *   - PermissionRequest:      tool_name, tool_input, permission_suggestions?
 *   - InstructionsLoaded:     loaded_instructions[]
 *   - ConfigChange:           changed_paths[]
 *   - TeammateIdle:           agent_id, idle_seconds
 */
export interface HookInputPayload {
  hook_event_name: HookEvent | string
  session_id: string
  transcript_path?: string
  cwd?: string
  permission_mode?: string
  agent_id?: string
  agent_type?: string
  /** Per-event fields. */
  [k: string]: unknown
}

/** Hook execution outcome — bridge → CLI shape (mirrors what a real script
 *  would print to stdout/stderr + exit code). */
export interface HookExecutionResult {
  /** Set by the transport, independently of the command's stderr. */
  receipt?: 'acknowledged' | 'unacknowledged'
  stdout: string
  stderr: string
  exitCode: number
  outcome: 'success' | 'error' | 'timeout' | 'cancelled'
  /** Optional structured output a `command` hook can return as JSON on
   *  stdout — picked up by CLI for `permissionDecision`, `updatedToolOutput`,
   *  `additionalContext`, etc. Bridge passes it through verbatim. */
  jsonOutput?: Record<string, unknown>
  durationMs: number
  /** Preserve an original HTTP hook's response when it needs server filtering. */
  httpStatus?: number
}
