import type { AgentEngine } from './engine-types.js'
import type { ToolCategory } from './client-tools.js'

// MCP tool call from server
export interface McpToolCall {
  requestId: string
  toolName: string
  input: Record<string, unknown>
  timestamp: number
}

export interface McpActivity extends McpToolCall {
  status: 'pending' | 'completed' | 'denied' | 'failed'
  result?: unknown
  durationMs?: number
}

// MCP tool result to send back
export interface McpToolResult {
  requestId: string
  result: unknown
  durationMs: number
}

export interface PermissionRequest {
  requestId: string
  toolName: string
  input: Record<string, unknown>
  category: ToolCategory
}

// Elicitation (interactive prompt from Claude)
export interface ElicitationRequest {
  requestId: string
  toolName: string
  message: string
  requestedSchema?: Record<string, unknown>
  /** A tool waits for the person's permission: its input, and whether the
   *  engine offers to allow it for the rest of the session (Always). */
  permission?: { input: Record<string, unknown>; always: boolean }
}

export interface ElicitationResponse {
  requestId: string
  action: 'accept' | 'deny' | 'dismiss'
  content?: Record<string, unknown>
}

// Session tree node
export interface TreeNode {
  id: string
  type: 'session' | 'agent' | 'team' | 'teammate'
  label: string
  status: 'active' | 'idle' | 'busy' | 'done' | 'error' | 'exited'
  model?: string
  children: TreeNode[]
  parentId?: string
  folderName?: string
  cwd?: string
  /** Auto-generated session topic from CLI (e.g. "Fix auth bug") */
  sessionTitle?: string
}

// Saved session for resume
export interface SavedSession {
  engine?: AgentEngine
  conversationId: string
  cwd: string
  label: string
  folderName: string
  model: string
  lastActivity: string
  // No message count: nothing counts a saved chat's messages, and the 0 older
  // clients stored was never a count (ConfigStore drops it on read).
}

// External MCP server configuration
export interface ExternalMcpServerConfig {
  id: string
  name: string
  type: 'http' | 'stdio' | 'sse' | 'ws'
  // HTTP/SSE/WS: URL endpoint (e.g. http://localhost:8080/mcp or ws://localhost:8080/mcp)
  url?: string
  headers?: Record<string, string>
  // stdio: command + args (e.g. "npx -y @modelcontextprotocol/server-github")
  command?: string
  args?: string[]
  env?: Record<string, string>
  /** Working directory for stdio spawn (mirrors CLI's `workingDirectory`). */
  workingDirectory?: string
  enabled: boolean
  /** True if this server was auto-discovered from local Claude settings */
  autoDiscovered?: boolean
  /** Source path of the .mcp.json file (for auto-discovered servers) */
  sourcePath?: string
  /** Where this server config came from */
  sourceType?: 'plugin' | 'claude-config' | 'project'
  /** Plugin name (for plugin-sourced servers) */
  pluginName?: string
  /** Original server key inside the plugin before bridge-internal scoping. */
  pluginServerName?: string
  /** Marketplace name (for plugin-sourced servers) */
  marketplace?: string
  /** Human-readable description */
  description?: string
  /** OAuth 2.0 configuration for HTTP/SSE servers. If present, the Authorization
   *  header is populated with a Bearer token obtained via the authorization-code
   *  flow (PKCE). Tokens are stored encrypted per server id. */
  oauth?: {
    /** Either the issuer URL or a full `.well-known/oauth-authorization-server` URL. */
    authServerUrl: string
    clientId: string
    /** Optional — confidential clients only. Omit for public (PKCE-only) clients. */
    clientSecret?: string
    scope?: string
    /** Fixed callback port. 0 or omitted = pick any free port. */
    callbackPort?: number
  }
}

export interface McpToolInfo {
  name: string
  description?: string
}

export interface ExternalMcpServerInfo extends ExternalMcpServerConfig {
  status: 'disconnected' | 'connecting' | 'connected' | 'error'
  tools: string[]
  toolInfos?: McpToolInfo[]
  resources?: McpResourceInfo[]
  resourceTemplates?: McpResourceTemplateInfo[]
  prompts?: McpPromptInfo[]
  error?: string
  /** The MCP revision this server answered in initialize. */
  protocolVersion?: string
  /** The server answered a revision this client does not speak (mcp-revisions.ts). */
  revisionRefusal?: import('./mcp-revisions.js').McpRevisionRefusal
  /** How the last start went, stage by stage (mcp-start-stages.ts). */
  startStages?: readonly McpStartStage[]
}

/** The stages of an MCP server start, in order: the process (stdio only), the
 *  first protocol answer, the agreed revision, the tool list, the tools taken
 *  by the Bridge server, and the tools listed by the engine. */
export const MCP_START_STAGES = ['spawn', 'connect', 'revision', 'tools', 'register', 'publish'] as const
export type McpStartStageName = (typeof MCP_START_STAGES)[number]
/** What stopped a stage: the class of the real cause (its text is `detail`). */
export type McpStartFailure =
  | 'missing-module'
  | 'command-not-found'
  | 'exit'
  | 'timeout'
  | 'revision'
  | 'auth'
  | 'network'
  | 'protocol'
  | 'error'
export interface McpStartStage {
  stage: McpStartStageName
  outcome: 'pending' | 'running' | 'ok' | 'failed' | 'skipped'
  /** The result (`12 tools`, `2025-11-25`) or the real cause of a failure. */
  detail?: string
  failure?: McpStartFailure
  /** Epoch ms of the last change. */
  at: number
}

export interface McpResourceInfo {
  uri: string
  name: string
  description?: string
  mimeType?: string
}

export interface McpResourceTemplateInfo {
  uriTemplate: string
  name: string
  description?: string
  mimeType?: string
}

export interface McpPromptInfo {
  name: string
  description?: string
  arguments?: { name: string; description?: string; required?: boolean }[]
}

/** Item returned by the official Anthropic MCP registry. */
export interface McpRegistryEntry {
  name: string
  title?: string
  description?: string
  repository?: string
  homepage?: string
  /** Installation hint: stdio command, http/sse URL, etc. */
  install?: {
    type: 'stdio' | 'http' | 'sse' | 'ws'
    command?: string
    args?: string[]
    url?: string
  }
}

// Marketplace info
export interface MarketplaceInfo {
  name: string
  source: { source: string; url?: string; repo?: string; path?: string }
  installLocation: string
  lastUpdated: string
  /** If false, skipped by background auto-refresh on app start. Missing ⇒ true. */
  autoUpdate?: boolean
  isAnthropicOfficial: boolean
}

// Plugin from a marketplace
export interface MarketplacePlugin {
  name: string
  version: string
  description: string
  author: string
  marketplace: string
  keywords: string[]
  pluginPath: string
  isInstalled: boolean
  hasCommands: boolean
}
