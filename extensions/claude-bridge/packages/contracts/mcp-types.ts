import type { AgentEngine } from './engine-types.js'
import type { ToolCategory } from './client-tools.js'
import type { PluginContentCounts } from './plugin-contents.js'
import type { PermissionSelection } from './permission-policy.js'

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
  /** When the card was shown (ms). */
  askedAt?: number
  /** A change of an extension: what the person decides about. It is asked every time. */
  review?: import('./extension-review.js').ExtensionReview
}

// Elicitation (interactive prompt from Claude)
export interface ElicitationRequest {
  requestId: string
  toolName: string
  message: string
  requestedSchema?: Record<string, unknown> | undefined
  /** A tool waits for the person's permission: its input, and whether the
   *  engine offers to allow it for the rest of the session (Always). */
  permission?: { input: Record<string, unknown>; always: boolean; reason?: string }
  /** A connector asks, not the model: its name, and the question without it. */
  connector?: ConnectorQuestion
  /** When the server asked (ms); absent from an older one. */
  askedAt?: number
}

export interface ConnectorQuestion {
  name?: string
  message: string
}

export interface ElicitationResponse {
  requestId: string
  action: 'accept' | 'deny' | 'dismiss'
  content?: Record<string, unknown>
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
  /** The permission the chat runs with; absent in an entry of an older client. */
  permissionSelection?: PermissionSelection | undefined
  // No message count: nothing counts a saved chat's messages, and the 0 older
  // clients stored was never a count (ConfigStore drops it on read).
}

// External MCP server configuration
export interface ExternalMcpServerConfig {
  pluginIconKey?: string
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
  /** Found in a file: the person's own, a plugin's or a project's. */
  autoDiscovered?: boolean
  /** Source path of the .mcp.json file (for auto-discovered servers) */
  sourcePath?: string
  /** Where this server config came from; `user`: the person's own. */
  sourceType?: 'plugin' | 'user' | 'project'
  /** Its file says `disabled`: it is off until the person turns it on. */
  offInFile?: boolean
  /** Folder of the project the server belongs to: only the chats inside it see the server. */
  projectRoot?: string
  /** A server that came with the project's files: it starts only once the person agreed. */
  consent?: { key: string; given: boolean }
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

// The client's report of each MCP server's start is a client frame: the packed client library carries no contracts.
import type { McpServerStart } from '@kamin/bridge-client/protocol'
export type { McpServerStart }

export interface ExternalMcpServerInfo extends ExternalMcpServerConfig {
  iconKey?: string
  /** How far the server got in starting, and why it stopped there (host start-report.ts). */
  start?: McpServerStart
  /** Advertised from the local schema cache until first use. */
  onDemand?: boolean
  status: 'disconnected' | 'connecting' | 'connected' | 'error'
  tools: string[]
  toolInfos?: McpToolInfo[]
  resources?: McpResourceInfo[]
  resourceTemplates?: McpResourceTemplateInfo[]
  prompts?: McpPromptInfo[]
  error?: string
  /** What of its lists could not be read; the server is connected and its tools work. */
  warning?: string
  /** The MCP revision this server answered in initialize. */
  protocolVersion?: string
  /** The server answered a revision this client does not speak (mcp-revisions.ts). */
  revisionRefusal?: import('./mcp-revisions.js').McpRevisionRefusal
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
  /** `owner/repo`, a URL without credentials, or a folder. Not in the answer to addMarketplace. */
  address?: string
  installLocation: string
  lastUpdated: string
  /** If false, skipped by background auto-refresh on app start. Missing ⇒ true. */
  autoUpdate?: boolean
  isAnthropicOfficial: boolean
}

// Plugin from a marketplace
export interface MarketplacePlugin {
  enabled?: boolean
  hasOptions?: boolean
  dependencies?: import('./plugin-contents.js').InstalledPluginInfo['dependencies']
  iconKey?: string
  name: string
  version: string
  description: string
  author: string
  marketplace: string
  keywords: string[]
  pluginPath: string
  isInstalled: boolean
  hasCommands: boolean
  counts?: PluginContentCounts
  /** Where it is installed, while those files are there (`isCached`). */
  installPath?: string
  isCached?: boolean
  /** The marketplace names a repository for it. */
  isRemoteSource?: boolean
  /** `false`: its files are not on this computer yet. */
  isDownloaded?: boolean
  /** It cannot be installed, and why; `declaredSourcePath` is what the marketplace says. */
  cloneFailed?: boolean
  cloneError?: string
  declaredSourcePath?: string
}
