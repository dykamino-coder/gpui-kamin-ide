import { ENGINE_ICONS } from '../../../server/src/shared/engine-icons'
import { ANTIGRAVITY_CHAT_COMMANDS } from '../../../server/src/shared/antigravity-chat-commands'
import { SLASH_COMMANDS } from '../../../server/src/shared/claude-chat-commands'
import { CODEX_CHAT_COMMANDS } from '../../../server/src/shared/codex-chat-commands'

/** The agent behind a chat: Claude Code, ChatGPT through Codex CLI, or
 *  Antigravity CLI — the server's registered engines (engine/engines.ts). */
/** The engines this client knew before servers described them (KNOWN_ENGINES,
 *  the stand-in registry for an older server). */
export const AGENT_ENGINES = ['claude', 'codex', 'antigravity'] as const
export type KnownAgentEngine = (typeof AGENT_ENGINES)[number]
/** An engine id as the server's registry names it. Opaque to the client: an
 *  engine the server describes is a full engine here without a client release;
 *  what it can do comes from its description, never from its name. */
export type AgentEngine = KnownAgentEngine | (string & {})

/** Engine ids are short lowercase tokens (the server registry's keys). */
const ENGINE_ID = /^[a-z][a-z0-9_-]{0,63}$/
export function isAgentEngine(value: unknown): value is AgentEngine {
  return typeof value === 'string' && ENGINE_ID.test(value)
}

/** A GPT model from the server's codex `model/list`. */
export interface CodexModelInfo {
  id: string
  model: string
  displayName: string
  description: string
  isDefault: boolean
  defaultReasoningEffort: string | null
  reasoningEfforts: string[]
  /** Font Awesome icon of the entry; absent: the engine's. */
  icon?: string
  /** The model id of each level, for an entry whose levels are variants of its id. */
  efforts?: Record<string, string>
}

/** An engine as the server's registry describes it to the chat (agent:preferences
 *  `engines`, server session-ws-agent.ts agentEngineInfos): the chat builds its
 *  menus from these instead of naming engines. */
export interface AgentEngineInfo {
  /** Dashboard product mark; missing on older servers. */
  brandIcon?: import('../../../server/src/shared/engine-icons').EngineBrandIcon
  id: AgentEngine
  name: string
  /** Font Awesome icon (`fa-…`). */
  icon: string
  /** The main-agent menu's line. */
  newChats: string
  /** The CLI's own name, heading its permission modes. */
  cliName: string
  /** Session permission modes (session:claude-permissions) or the engine's collaboration modes. */
  modes: 'session' | 'collaboration'
  /** The chat shows the level the engine reports, not the user's last pick. */
  reportsEffort: boolean
  /** Whether a conversation exposes a terminal console. */
  hasConsole?: boolean
  supportsUserCommands?: boolean
  consoleModeHint: string | null
  consoleWaitsForOutput: boolean
  saysNoPlanLimits: boolean
  /** The native CLI delegates permission enforcement to the client gateway. */
  workspacePermissionsFollowMode?: boolean
  immediateClarification?: boolean
  /** Native interactive commands; absent on legacy servers. */
  slashCommands?: readonly { name: string; description: string }[]
  /** Price table of the engine's usage lines (server shared/engine-pricing.ts); absent from older servers. */
  pricing?: 'anthropic' | 'openai' | 'google' | 'unpriced'
}

/** What the client says of an engine it has no description of (the registry
 *  has not arrived, or the engine is newer than this build): its id and no
 *  special traits — never another engine's. */
export function undescribedEngine(id: AgentEngine): DescribedEngineInfo {
  return {
    id,
    name: id,
    icon: 'fa-robot',
    newChats: `New chats run ${id}`,
    cliName: id,
    modes: 'session',
    reportsEffort: false,
    hasConsole: false,
    supportsUserCommands: false,
    consoleModeHint: null,
    consoleWaitsForOutput: false,
    saysNoPlanLimits: false,
    pricing: 'unpriced',
    slashCommands: [],
  }
}

/** The engine of data that names none (servers that do not tag it run it). */
export const LEGACY_ENGINE: AgentEngine = 'claude'

/** The registry as it was before servers sent it (agent:preferences without
 *  `engines`); a newer server's list replaces it. */
export type DescribedEngineInfo = AgentEngineInfo & {
  slashCommands: NonNullable<AgentEngineInfo['slashCommands']>
}
export const KNOWN_ENGINES: readonly DescribedEngineInfo[] = [
  {
    hasConsole: true,
    supportsUserCommands: true,
    brandIcon: ENGINE_ICONS.claude,
    id: 'claude',
    name: 'Claude',
    icon: 'fa-gem',
    newChats: 'New chats run Claude Code',
    cliName: 'Claude Code',
    modes: 'session',
    reportsEffort: false,
    consoleWaitsForOutput: false,
    saysNoPlanLimits: false,
    pricing: 'anthropic',
    slashCommands: SLASH_COMMANDS,
    consoleModeHint:
      'At the idle prompt, use Shift+Tab for Manual, Accept edits, Plan and any extra modes enabled by Claude Code.',
  },
  {
    hasConsole: true,
    supportsUserCommands: true,
    brandIcon: ENGINE_ICONS.codex,
    id: 'codex',
    name: 'ChatGPT',
    icon: 'fa-robot',
    newChats: 'New chats run ChatGPT through Codex',
    cliName: 'Codex',
    modes: 'collaboration',
    immediateClarification: true,
    reportsEffort: true,
    consoleModeHint: null,
    consoleWaitsForOutput: true,
    saysNoPlanLimits: true,

    pricing: 'openai',
    slashCommands: CODEX_CHAT_COMMANDS,
  },
  {
    hasConsole: true,
    supportsUserCommands: true,
    brandIcon: ENGINE_ICONS.antigravity,
    id: 'antigravity',
    name: 'Antigravity',
    icon: 'fa-rocket',
    newChats: 'New chats run the Antigravity CLI',
    cliName: 'Antigravity CLI',
    modes: 'session',
    reportsEffort: true,
    consoleModeHint: null,
    consoleWaitsForOutput: false,
    saysNoPlanLimits: false,
    pricing: 'google',
    workspacePermissionsFollowMode: true,
    immediateClarification: true,
    slashCommands: ANTIGRAVITY_CHAT_COMMANDS,
  },
]

/** The server's shared ChatGPT account, as the chat may show it (no tokens). */
export interface CodexAccountInfo {
  loggedIn: boolean
  email?: string | null
  planType?: string | null
  error?: { kind: string; message: string; detail?: string } | null
}

export interface CodexModelsPayload {
  models: CodexModelInfo[]
  /** This server cannot run codex (not installed / does not start): the reason. */
  unavailable?: string | null
  account?: CodexAccountInfo
  error?: { kind: string; message: string; detail?: string }
}

/** engine:models — an engine's selector list from its server driver; the
 *  entries have the codex list's shape. `engine` null: the request was refused. */
export interface EngineModelsPayload {
  engine: AgentEngine | null
  models: CodexModelInfo[]
  error?: string
  /** This server cannot run the engine (not installed, does not start). */
  unavailable?: string | null
  /** The engine's account is not signed in: the reason. */
  signedOut?: string | null
}

/** Whether this Bridge server can run chats on an engine: signed in, signed
 *  out (with the reason) or not known yet (null — nothing is disabled). */
export interface EngineAuth {
  loggedIn: boolean | null
  reason: string | null
}

/** Claude and codex always; another engine once the server reports it. */
export type EngineAuthState = Record<'claude' | 'codex', EngineAuth> & Partial<Record<AgentEngine, EngineAuth>>

/** agent:preferences: the user's main agent and the engines' sign-in state. */
export interface AgentPreferencesPayload {
  defaultEngine?: AgentEngine
  auth?: EngineAuthState
  /** The registered engines, in registry order (newer servers). */
  engines?: AgentEngineInfo[]
  error?: string
}

export interface ConnectionConfig {
  serverUrl: string
  token: string
  /** Caller-minted id of the tab to create (tab:create only). */
  tabId?: string
  cwd?: string
  whisperUrl?: string
  whisperToken?: string
  whisperModel?: string
  /** Engine of a NEW chat in this tab (absent → Claude). A resumed chat keeps
   *  the engine of its transcript; the server decides. */
  engine?: AgentEngine
  /** Model the new chat should start on (a GPT id for a codex chat). */
  model?: string
  /** Restored per-tab effort, applied before the first model request. */
  effort?: string
}

export interface ConnectionState {
  status: 'disconnected' | 'connecting' | 'connected' | 'error'
  /** Opaque ConnectionManager instance id. A new extension-host/manager may
   *  restart revision numbering, so authority changes reset ordering. */
  authority: string
  /** Supervisor-issued extension-host generation. It survives child crashes and
   *  cannot move backwards because of a wall-clock adjustment. */
  authorityGeneration: number
  /** Monotonic manager sequence inside one extension-host generation. */
  authoritySequence: number
  /** Monotonic per-tab revision. Renderer snapshots and live events use it to
   *  reject an older connection state that arrives after a newer one. */
  revision: number
  sessionId?: string
  error?: string
  resumeNotFound?: boolean
  /** Epoch ms of the scheduled reconnect. The UI counts down to it, which a
   *  message baked at schedule time ("in 8s") cannot do — that number is stale
   *  the moment it is written, so a user watching a long backoff could not tell
   *  a pending retry from a stalled one. */
  nextRetryAt?: number
  /** Which attempt the pending retry will be. Retries never stop, so this is
   *  what shows the loop is alive. */
  retryAttempt?: number
  /** Why the server keeps refusing this tab, from an allowlisted close code
   *  (BR-05B). Stays set across retries until the tab connects. */
  refusal?: ConnectionRefusal
  /** Allowlisted diagnostic only; the server-provided close reason is excluded. */
  closeCode?: number
  /** The server's input budget for this chat: the largest message it takes. */
  inputBytes?: number
}

/** A refusal the client can name without trusting server text. `session-limit`:
 *  close code 4002, the token already has the maximum number of sessions. */
export type ConnectionRefusal = 'session-limit'

// Tab info for sidebar rendering
export type WorkspacePermissionMode = 'ask' | 'acceptEdits' | 'readOnly' | 'dontAsk' | 'bypassPermissions'

export interface TabInfo {
  /** Restored chat that shows history but has no CLI attached until the user acts in it. */
  dormant?: boolean
  /** Policy enforced by this tab's workspace host for incoming tool calls. */
  workspacePermission?: WorkspacePermissionMode
  /** Explicit unified engine + Bridge choice (absent on legacy chats). */
  permissionSelection?: import('../../../server/src/shared/permission-policy').PermissionSelection
  /** A Console choice the engine has not run yet: neither layer has changed. */
  permissionPending?: boolean
  claudePermissions?: {
    available: string[]
    selected?: string
    requested?: string
    reason?: string
  }
  codexCollaboration?: {
    selected: 'default' | 'plan'
    available: ('default' | 'plan')[]
  }
  id: string
  cwd: string
  label: string // "#1", "#2", etc.
  folderName: string // basename(cwd) for grouping
  createdAt: string // ISO timestamp
  status: ConnectionState['status']
  /** Revision of the atomic connection slice copied into this tab snapshot. */
  connectionAuthority: string
  connectionAuthorityGeneration: number
  connectionAuthoritySequence: number
  connectionRevision: number
  /** The server's input budget for this chat (ConnectionState.inputBytes). */
  inputBytes?: number
  /** Latest connection/session failure surfaced in the status tooltip. */
  error?: string
  resumeNotFound?: boolean
  /** Mirrored from the tab's ConnectionState so the header can count down to a
   *  pending reconnect (see ConnectionStatusBadge). */
  nextRetryAt?: number
  retryAttempt?: number
  refusal?: ConnectionRefusal
  effort?: string // current effort level (high, low, medium, default)
  model?: string // current model (opus, sonnet, haiku)
  /** The chat's agent (absent from older hosts → Claude). */
  engine?: AgentEngine
  sessionTitle?: string // auto-generated topic ("Fix auth bug")
  conversationId?: string // CLI conversation UUID (for resume dedup)
  sessionId?: string // server-side PTY session ID
  settingsDir?: string // server-side settings directory path
  pinned?: boolean // user-pinned tab (persisted per-token)
}

export interface PersistedTabState {
  engine?: AgentEngine
  id: string
  title: string
  cwd: string
  conversationId?: string
  pinned: boolean
  order: number
  /** Position in the top TabsBar strip (linear, ignores folder grouping).
   *  -1 = not placed in strip order yet (fresh tab, falls to the end). */
  topOrder?: number
}

/** A page's start in one reply: the reads that gate its first screen. */
export interface StartState {
  config: ConnectionConfig
  tabs: TabInfo[]
  /** Saved pins and order; null when they could not be read. */
  persisted: PersistedTabState[] | null
  activeTabId: string | null
  /** The chat's tab whose history the host sends right behind this reply:
   *  the page does not ask for it again. */
  replayingTabId?: string | null
}

// Permission decision
export type PermissionDecision = 'allow_once' | 'allow_session' | 'always' | 'deny'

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
  messageCount: number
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
  /** Root of the project whose `.mcp.json` declares this server. A stdio
   *  server without `workingDirectory` starts there, as under the CLI. */
  projectRoot?: string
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

export type {
  ElicitationRequest,
  KaminBridgeApi,
  MarketplaceInfo,
  MarketplacePlugin,
  McpToolCall,
  PermissionRequest,
  SessionUsage,
  SessionUsageWindow,
} from '../../../webview/shared/types'

/** Sent with a submission: the composer draft that produced it. */
export interface SubmissionContext {
  original?: import('../../../server/src/shared/navigation').NavigationDraft
}
export interface SubmissionUpdate {
  /** A refusal its chat's input could not take back: the host keeps it whole
   *  (claimed through claimRefusalRestores) and views offer it back. */
  kept?: { bytes: number }
  /** Receipts to views carry no text (the sender has it): at most a preview. */
  preview?: string
  /** The preview is the start of a longer text: the host gives the whole by id (submission:draft). */
  truncated?: boolean
  navigation?: import('../../../server/src/shared/navigation').NavigationPanel
  /** Addressed action refusal; never changes the delivery outcome. */
  actionRejected?: boolean
  localResponseTitle?: string
  /** Local CLI output, without a model turn or terminal panel. */
  localResponse?: string
  localResponseKind?: 'session-help'
  localResponseEngine?: string
  /** Dismiss acknowledged that a replacement CLI has no such receipt. */
  receiptMissing?: boolean
  /** Explicit close is valid only for this observed dialog epoch. */
  dialogEpoch?: string
  /** Refused before reaching the engine; its draft goes back to a composer. */
  rejected?: boolean
  /** The refused draft (text and attachments), for whichever view receives it. */
  restore?: import('../../../server/src/shared/navigation').NavigationDraft
  /** Repeated state on attach or duplicate send; never restores a draft. */
  snapshot?: boolean
  committed?: boolean

  id: string
  text?: string
  state?: 'queued' | 'sending' | 'native' | 'read' | 'cancelled' | 'uncertain' | 'fallback'
  uuid?: string
  cancelable?: boolean
  retryable?: boolean
  warning?: string
  capable?: boolean
  /** Server time (ms) the server first accepted this id. */
  createdAt?: number
  /** Reattach snapshot (`id: ''`): ids the server still tracks. */
  known?: string[]
}
