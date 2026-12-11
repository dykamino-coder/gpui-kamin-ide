// ============================================================================
// PTY Session Types
// ============================================================================

import type { WebSocket as WS } from 'ws'
import type { PendingElicitation } from './elicitation'
import type { AgentEngineId } from '../../shared/agent-events'
import type { ChatPermissionPolicy } from '../../shared/permission-policy'

/** Input side of a session driven by a non-PTY engine (codex app-server).
 *  session-io delegates to it instead of writing a terminal. */
export interface SessionAgentInput {
  /** Keep the engine's workspace description aligned with the host tool gate. */
  setWorkspacePermission?(mode: ChatPermissionPolicy): void
  /** A whole user message; the engine sends receipts itself, carrying
   *  `userText` (what the user wrote, without Bridge's hidden context). */
  submit(text: string, submissionId?: string, userText?: string, accepted?: () => void): void
  /** Show cached engine status without submitting a model turn. */
  showStatus?(text: string, submissionId?: string): void
  /** Raw terminal input. Only Ctrl+C (interrupt) has a meaning; false = ignored. */
  input(data: string): boolean
  /** Re-send the engine's live turn state to a newly attached client: an edge
   *  sent while no client was attached is otherwise lost for good. */
  replay?(): void
  /** Work in progress that keeps the chat awake (idle hibernation); null = idle. */
  liveWork?(): 'turn' | 'submission' | null
  /** The chat's action on a message that waits for the turn's end (steer, cancel). */
  action?(id: string, action: string): void
  /** Escape: the messages that still wait go back to their senders (their ids). */
  returnQueue?(): string[]
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

/** What a client host declared about itself at session create/resume (INC-2026-0097). */
export interface HostDeclaration {
  /** Built-in tool names the host can execute. */
  tools: string[]
  /** Node-style platform id: win32, darwin, linux or another short token. */
  platform: string
  /** Noun phrase naming where the tools run, e.g. "the user's machine". */
  place: string
  /** Client home used by hook path conditions rooted at `~/`. */
  home?: string
}

export type SessionState = 'starting' | 'running' | 'exiting' | 'exited'

export interface McpLogEntry {
  ts: number
  method: string
  status: 'ok' | 'error'
  error?: string
  durationMs?: number
  /** Where a forwarded tool call spent its time (mcp-trace). */
  phases?: import('../pty/mcp-trace').McpPhases
}

export interface SessionTeardown {
  startedAt: number
  timer: NodeJS.Timeout | null
  finalized: boolean
}

/** A chat whose conversation spans engines (conversation/manifest.ts). */
export interface ConversationBinding {
  /** Logical conversation id: the id the client holds. */
  id: string
  /** The conversation's own settings directory (manifest + unified log). */
  dir: string
}

export interface PtySession {
  id: string
  /** Agent engine; the core sets it when it registers the session
   *  (session-core.ts). Optional only for sessions built by tests. */
  engine?: AgentEngineId
  /** Present when the engine is not a PTY CLI (see SessionAgentInput). */
  agentInput?: SessionAgentInput
  pty: ReturnType<typeof import('node-pty').spawn>
  ws: WS
  /** Token-based user identity */
  userName: string
  tokenId: string
  /** Temp directory for this session's settings.json, .claude/, etc. */
  settingsDir: string
  /** User's working directory on their machine (from the client host) */
  cwd: string
  state: SessionState
  createdAt: Date
  lastActivityAt: Date
  /** Running count of MCP tool calls executed */
  mcpCallCount: number
  /** Running count of user inputs (Enter presses) */
  inputCount: number
  /** Dashboard live counters, recomputed from the JSONL on every replay and
   *  incremented on tail (replay-safe — reset at replay start). */
  userMessages: number
  assistantMessages: number
  /** Real context window at the last assistant turn (input + cache tokens). */
  contextTokens: number
  /** Cumulative API throughput: input + cache_read + cache_write + output. */
  totalTokens: number
  /** Costs reported by each CLI, distinct from Bridge's token-price estimate. */
  engineCosts?: Record<string, { usd: number; estimated: boolean }>
  /** MCP HTTP request log for debugging (last N entries) */
  mcpLog: McpLogEntry[]
  /** Whether MCP initialize succeeded */
  mcpInitialized: boolean
  /** The instructions the gateway last served this session's CLI (initialize or server/discover). */
  gatewayInstructions?: string
  /** Last MCP error */
  mcpLastError: string | null
  /** Secret token for MCP HTTP auth (per-session) */
  mcpEndpoint?: { id: string; token: string }
  mcpToken: string
  /** Set by an engine driver whose CLI speaks its own hook protocol (not
   *  Claude Code's): the shared hook route (hooks/routes.ts) hands it the
   *  engine's event and payload, and the returned object is the hook's stdout
   *  JSON (undefined: nothing). A throw answers HTTP 500, so the relay applies
   *  its per-event failure answer. */
  nativeHooks?: (event: string, payload: Record<string, unknown>) => object | undefined | Promise<object | undefined>
  /** Set by an engine driver that takes the chat's permission mode as a launch
   *  setting (SessionConfig.permissionMode): the modes the chat may pick. A
   *  change restarts the engine with it (permission-modes.ts). */
  permissionModes?: readonly string[]
  /** Called when a Ctrl+C from the user is about to reach the engine's PTY
   *  (session-io.ts writeInputToSession): a driver whose engine reports no
   *  end for an interrupted turn ends it on its next idle state. */
  onUserInterrupt?: () => void
  /** The driver's word that a menu, panel or picker of the CLI has the keys:
   *  an arrow typed in the console moves its selection and recalls no draft
   *  into the prompt (session-input-coordinator.ts). */
  arrowsNavigate?: () => boolean
  /** Open only between `destroySession()` and the finalizer. The CLI fires
   *  `SessionEnd` while it is already exiting, so its relay call has to keep
   *  resolving after the session stopped taking normal work; everything else
   *  is refused for the same window. Closed by the first SessionEnd, by PTY
   *  exit, or by a short timeout — whichever lands first. */
  teardown?: SessionTeardown
  /** Accumulated PTY output lines (used by output debounce) */
  outputBuffer: string[]
  /** Running byte total of outputBuffer, maintained incrementally so the hot
   *  output path never re-sums the whole (≤5000-line) buffer on every chunk. */
  outputBufferBytes: number
  /** Private output batching lifecycle; reset on attachment changes, dispose on teardown. */
  outputDebounce?: {
    reset(): void
    dispose(): void
    /** The client has drawn console output up to this `total` of the current connection. */
    taken(total: unknown): void
  }
  /** ms timestamp of the last client `session:resize`. A visible KaminIDE
   *  console heartbeats a resize every ~5s; silence ⇒ nobody's watching this
   *  console. Used by the opt-in idle-console PTY shrink. */
  lastResizeAt: number
  /** True while the PTY is held at the tiny idle-console size (opt-in shrink);
   *  cleared the moment a real client resize restores the viewport. */
  consoleShrunk: boolean
  /** Watcher of the status-line result file (live limits / context fill). */
  statusLineWatcher?: { stop(): void }
  /** JSONL file watcher for streaming session logs */
  jsonlWatcher?: {
    stop(): void
    getFilePath(): string | null
    replayAll?(history?: SessionConfig['history']): void
    historyRewritten?(): void
    /** Follow an inline /resume reported by the CLI's SessionStart hook. */
    adoptResumedTranscript?(conversationId: string): boolean
    /** An engine's projection moved to another conversation's file (agy's /clear). */
    followFixedTranscript?(file: string): boolean
    segmentRange?(fromTs: string, toTs: string): Promise<{ lower: number; upper: number } | null>
    scanSubagents?(): Promise<void>
    selectSubagent?(agentId: string | null): void
    /** Send everything after a byte offset — the incremental catch-up for a
     *  client that already mirrors the transcript. Callers must verify the
     *  file's fingerprint first. */
    streamFrom?(offset: number, live: () => boolean): Promise<number>
    /** The CLI signalled activity (a hook); look at the transcript now. */
    poke?(): void
  }
  /** The subagent the client's Agents reader has open; a watcher started
   *  later (a chat woken from its history) streams it too. */
  subagentSelection?: string | null
  /** What the client host declared it can execute; absent for older clients. */
  host?: HostDeclaration
  /** Tool definitions registered for this session (dynamic list) */
  registeredTools: ToolDefinition[]
  /** External MCP resources/prompts flattened into the bridge MCP server. */
  registeredResources: ExternalResourceDefinition[]
  registeredResourceTemplates: ExternalResourceTemplateDefinition[]
  registeredPrompts: ExternalPromptDefinition[]
  /** Claude CLI's internal conversation ID (for --resume) */
  cliConversationId: string | null
  /** Прежние conversationId этой сессии (авто-compact меняет файл/id):
   *  reattach-finder матчит и по ним — клиент со старым id из metadata
   *  обязан находить живую сессию, а не резюмить скомпакченный файл. */
  conversationAliases?: string[]
  /** Resume asked for a conversation this server doesn't have — a FRESH
   *  session was started instead. The WS layer tells the client immediately
   *  (jsonl:status replayComplete + warning) so the chat doesn't sit in
   *  "Loading conversation…" until the first JSONL write. */
  resumeNotFound?: boolean
  /** A resumed codex chat that never ran a turn continues on a new thread
   *  (codex had no rollout to resume): not an error for the client, but there
   *  is nothing to replay, and the new thread id reaches it with its transcript. */
  resumedOnFreshThread?: boolean
  /** Set when the chat's conversation spans engines: the client is served the
   *  conversation's unified log, the engine runs one segment of it. */
  conversation?: ConversationBinding
  /** Copies this segment's native transcript into the unified log. */
  segmentPump?: { flush(): void; stop(): void }
  /** Engine switch: attaches the transcript once the switch commits. */
  attachTranscript?: () => void
  /** Whether this session is a sub-agent (shorter idle timeout) */
  isSubAgent: boolean
  /** Parent session ID (for agent tree) */
  parentSessionId: string | null
  /** Child session IDs (agents/teammates) */
  childSessions: string[]
  /** Pending elicitation requests awaiting user response */
  pendingElicitations: Map<string, PendingElicitation>
  /** Session title extracted from CLI terminal title (OSC escape sequence) */
  sessionTitle: string | null
  /** Latest parsed CLI status-line text ("Shenaniganing… (58s · ↓ 219 tokens)") — optional */
  lastStatusText?: string
  /** Whether this session is being restarted (effort change) — suppresses exit handling */
  isRestarting: boolean
  /** Current effort level (preserved across restarts) */
  effort: string | null
  /** Current model (preserved across restarts) */
  model: string | null
  /** MITM streaming proxy (per-session port + CA). Optional — only present
   *  when streaming is enabled for this user's token. Closed in onExit. */
  streamingProxy?: { port: number; caCertPath: string; stop: () => Promise<void>; interrupt: () => void }
  /** Hash of the bearer token (per-token sync-dir key). Kept so restarts
   *  (model/effort change) re-generate settings.json with the same synced
   *  hooks/skills inputs as the original create. */
  bearerHash?: string
  /** Set when the client WS dropped without an explicit session:end. The CLI
   *  keeps running for a grace window awaiting reattach — killing it mid-turn
   *  is what used to corrupt the conversation JSONL (partial writes, dangling
   *  tool_use, double-writer on instant reconnect). */
  detachedAt?: Date | null
  /** Destroys the session when the detach grace window expires. */
  detachGraceTimer?: NodeJS.Timeout | null
  /** Negotiated streaming protocol (>=1 → emit `streaming:delta` between
   *  boundary snapshots; 0/undefined → legacy full-snapshot every tick).
   *  Refreshed on reattach so a resumed client gets the mode it just asked for. */
  streamProtocol?: number
  /** The create/resume config this session was started from. Idle hibernation
   *  respawns the CLI from it, so a woken chat keeps its prompt, mirror dir,
   *  host declaration and engine exactly as the client asked for them. */
  launchConfig?: SessionConfig
  /** Set by hibernateSession(): the PTY is being stopped on purpose; the
   *  client keeps the chat and must not see a session:exit. */
  hibernating?: boolean
  /** ms timestamp of a pending ScheduleWakeup seen in the transcript. The
   *  session never hibernates before it fires (plus a margin). */
  scheduledWakeupAt?: number
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

export interface ToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** Routing metadata from the client MCP manager; not part of tools/list JSON. */
  serverName?: string
}

export interface ExternalResourceDefinition {
  uri: string
  name: string
  description?: string
  mimeType?: string
  serverId: string
  rawUri: string
}

export interface ExternalResourceTemplateDefinition {
  uriTemplate: string
  name: string
  description?: string
  mimeType?: string
  serverId: string
  rawUriTemplate: string
}

export interface ExternalPromptDefinition {
  name: string
  description?: string
  arguments?: unknown[]
  serverId: string
  rawName: string
}

// ---------------------------------------------------------------------------
// Session config for creation
// ---------------------------------------------------------------------------

export interface SessionConfig {
  hookSyncFailed?: boolean
  codexHookProtocol?: 1
  /** Preserve an untouched CLI session's native identity during the first mode change. */
  pristineClaudeId?: string
  /** Explicit, per-conversation selection accepted by Bridge for the native CLI launch. */
  claudePermissionMode?: import('../pty/claude-permissions').ClaudeMode
  /** The chat ran in Bypass when it was switched to Plan: only then may the
   *  Plan launch keep Bypass available for the approved plan to return to. */
  claudeBypassBeforePlan?: boolean
  /** The chat's permission mode for an engine whose driver declares its modes
   *  (PtySession.permissionModes); the driver turns it into launch flags. */
  permissionMode?: string
  /** Independent host workspace policy, retained across engine switches. */
  workspacePermission?: ChatPermissionPolicy
  /** Working directory for Claude CLI */
  cwd?: string
  /** Initial terminal dimensions */
  cols?: number
  rows?: number
  /** Additional Claude CLI flags */
  extraArgs?: string[]
  /** How the CLI asks the API to return thinking. `summarized` (the default)
   *  returns readable summaries; `updates` is the CLI's own default, which
   *  returns most thinking as a signature without text (INC-2026-0098). */
  thinkingDisplay?: 'summarized' | 'updates'
  /** The user's standing instructions, APPENDED to the technical system prompt
   *  (never replacing it — see buildSystemPrompt). Client-supplied per session. */
  basePrompt?: string
  /** Resume a previous conversation */
  resumeConversationId?: string
  /** Return without creating a session when the transcript is absent. */
  noSpawnOnNotFound?: boolean
  /** Mark as sub-agent session */
  isSubAgent?: boolean
  /** Parent session ID for agent tree */
  parentSessionId?: string
  /** Effort level for Claude CLI (low/medium/high) */
  effort?: string
  /** Model for Claude CLI (opus/sonnet/haiku) */
  model?: string
  /** Reuse existing settingsDir (for restart with --resume — keeps same slug so CLI finds JSONL) */
  reuseSettingsDir?: string
  /** Hash of bearer token (first 16 chars of sha256) — for per-token sync data lookup */
  bearerHash?: string
  /** Client streaming-protocol version negotiated at connect (>=1 → deltas). */
  protocolVersion?: number
  /** `continued`: the client already got this history from the opening's
   *  preview (session-history-preview.ts); the watcher goes on from `cursor`
   *  without announcing a new search. */
  history?: {
    mode?: 'paged'
    cursor?: { head: string; pos: number; lastPos?: number; lastUuid?: string }
    continued?: true
  }
  /** Absolute dir on the CLIENT machine where the full transcript is mirrored.
   *  Surfaced in the system prompt so Claude can read its own history (the
   *  user-tools file MCP runs on that same machine). */
  transcriptMirrorDir?: string
  /** Normalized host declaration (tools, platform, place); absent → legacy full set. */
  host?: HostDeclaration
  /** Agent engine requested by the client; absent → Claude. A chat keeps its
   *  engine for life: resume detects it from the transcript. */
  engine?: AgentEngineId
  /** Start (or resume) this segment of a multi-engine conversation. Server-set. */
  conversation?: ConversationBinding
  /** Engine switch (server-set): the joining segment's session, in its settings
   *  directory; the conversation moves to it only after it started. `resume`:
   *  the engine's own earlier native session of this conversation, continued. */
  segmentStart?: { settingsDir: string; resume?: string }
  /** Engine switch (server-set): attach the transcript later (attachTranscript). */
  deferTranscript?: boolean
  /** Engine switch (server-set): the chat's live session this one takes over.
   *  The chat keeps its place in the session limits (SessionAdmission). */
  replaces?: PtySession
  /** This chat's client catalog, available when the engine first connects. */
  carryRegistrations?: Partial<
    Pick<PtySession, 'registeredTools' | 'registeredResources' | 'registeredResourceTemplates' | 'registeredPrompts'>
  >
}

// ---------------------------------------------------------------------------
// Session tree (for sidebar)
// ---------------------------------------------------------------------------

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

/** Saved session for resume (stored in the bridge configuration store). */
export interface SavedSession {
  conversationId: string
  cwd: string
  label: string
  folderName: string
  model: string
  lastActivity: string
  messageCount: number
}

// ---------------------------------------------------------------------------
// Per-token sync data (VSIX bridge host → Bridge)
// ---------------------------------------------------------------------------

export interface SyncPluginData {
  componentSources?: Record<string, string>
  rules?: Record<string, string>
  id: string
  name: string
  marketplace: string
  sourceRoot: string
  manifest: Record<string, unknown>
  skills: Record<string, string>
  agents: Record<string, string>
  commands: Record<string, string>
  workflows: Record<string, string>
  outputStyles: Record<string, string>
  themes: Record<string, string>
  hooks: Record<string, unknown>
  settings?: string
  /** Hooks module paths relative to the proxy plugin's `hooks/` directory. */
  modules?: string[]
  /** Plugin file tree (relativePath → file), present only with `modules`. */
  files?: Record<string, SyncPluginFile>
}

export interface SyncPluginFile {
  encoding: 'utf8' | 'base64'
  content: string
}

export interface SyncUserData {
  componentSources?: Record<string, string>
  rules?: Record<string, string>
  toolHookPlugins?: Array<{ id: string; sourceRoot: string; hooks: Record<string, unknown[]> }>
  skills: Record<string, string> // relativePath → fileContent
  agents: Record<string, string>
  commands: Record<string, string> // ~/.claude/commands/*.md — custom slash commands
  plugins: Record<string, SyncPluginData>
  settings?: string
  claudeMd?: string
  agentsMd?: string // ~/.claude/AGENTS.md (applied only without a user CLAUDE.md)
}

export interface SyncProjectData {
  componentSources?: Record<string, string>
  plugins?: Record<string, SyncPluginData>
  toolHookPlugins?: Array<{ id: string; sourceRoot: string; hooks: Record<string, unknown[]> }>
  skills: Record<string, string>
  rules: Record<string, string>
  agents: Record<string, string>
  commands: Record<string, string> // .claude/commands/*.md
  settings?: string // .claude/settings.json (hooks and project config)
  claudeMd?: string // root CLAUDE.md
  dotClaudeMd?: string // .claude/CLAUDE.md
  agentsMd?: string // root AGENTS.md (CLI fallback when the project has no CLAUDE.md)
  dotAgentsMd?: string // .claude/AGENTS.md
  claudeJson?: string // .claude.json
  projectPath: string // for identification
}
