// What the client of a workspace host offers an embedding page.
import type { SubmissionApi } from '@kamin/bridge-contracts/types'
import type { HostBase } from './address'
import type { HooksApi } from './hooks'
import type { McpApi } from './mcp'
import type { MonitorsApi } from './monitors'
import type { AgentsApi, PluginsApi, SkillsApi } from './plugins'
import type { ExtensionsApi } from './extensions'
import type { SourcesApi } from './sources'
import type { BridgeSocketLike, BridgeSocketOptions, ConnectionState } from './socket'
import type { Dispose } from './transport'
import type {
  AgentEngine,
  CreatedDirectory,
  CreateTabOptions,
  ElicitationRequest,
  EngineModelsPayload,
  EngineSwitchProgress,
  JsonlEntry,
  JsonlStatus,
  PermissionDecision,
  PermissionRequest,
  PreviewState,
  SavedSession,
  SessionActivity,
  SessionRestarted,
  SessionUsage,
  StreamingDelta,
  SubagentEntries,
  Tab,
  TabId,
  ToolPermissionMode,
  UserQuestion,
} from './types'

export interface BridgeClientOptions {
  /** Workspace origin, e.g. https://studio.example/workspace-proxy origin. Defaults to location.origin. */
  origin?: string
  /**
   * Where the host's paths are published when a gateway puts them under a
   * prefix: `/bridge` opens at `<base.ws>/bridge`, `/preview/state` is requested
   * at `<base.http>/preview/state`. Default: the root of `origin`.
   */
  base?: HostBase
  createSocket?: (url: string) => BridgeSocketLike
  /** Keeps the host's logical file view across reloads; sessionStorage by default. */
  fileViewIdentity?: BridgeSocketOptions['fileViewIdentity']
  /** Re-send `workspace:sync` after a reconnect so subscriptions receive a fresh snapshot. Default true. */
  syncOnReconnect?: boolean
  fetch?: typeof fetch
  /** Rejects sync() when the host sends no snapshot in time. Default 15 s. */
  syncTimeoutMs?: number
}

export interface WorkspaceSnapshot {
  tabs: Tab[]
  active: TabId | null
}

export interface BridgeClient extends SubmissionApi {
  readonly connectionState: ConnectionState
  onConnectionState(listener: (state: ConnectionState) => void): Dispose
  /** Opens /bridge with the existing cookie session. Resolves when connected;
   * rejects when the host requires sign-in or closes the connection. */
  connect(): Promise<void>
  disconnect(): void

  /** Raw channels. Invokes are never retried; a disconnect rejects them with an unknown outcome. */
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>
  send(channel: string, ...args: unknown[]): void
  on(channel: string, listener: (...args: unknown[]) => void): Dispose

  /** Full snapshot: tabs, active tab, then its transcript through the event subscriptions. */
  sync(): Promise<WorkspaceSnapshot>
  tabs(): Tab[]
  activeTabId(): TabId | null
  createTab(options?: CreateTabOptions): Promise<TabId>
  resumeSession(conversationId: string, options?: CreateTabOptions & { label?: string }): Promise<TabId>
  switchTab(id: TabId): void
  closeTab(id: TabId): void
  submitPrompt(tab: TabId, text: string, submissionId?: string, original?: unknown): void
  interrupt(tab: TabId): void
  onMessageDisplay(listener: (tab: TabId, messageId: string, displayContent: string) => void): Dispose
  onJsonlEntries(listener: (tab: TabId, entries: JsonlEntry[]) => void): Dispose
  onStreaming(listener: (tab: TabId, entry: JsonlEntry) => void): Dispose
  onStatus(listener: (tab: TabId, status: JsonlStatus) => void): Dispose
  onTabsChanged(listener: (tabs: Tab[], active: TabId | null) => void): Dispose
  /** Live appends between whole transcript entries; only while the server streams for this credential. */
  onStreamingDelta(listener: (tab: TabId, delta: StreamingDelta) => void): Dispose
  onActivity(listener: (tab: TabId, activity: SessionActivity) => void): Dispose
  /** Model, effort, context fill and plan limits for a status line. */
  onUsage(listener: (tab: TabId, usage: SessionUsage) => void): Dispose
  /** Conversations of this workspace that resumeSession() can reopen. */
  savedSessions(): Promise<SavedSession[]>

  /** Approval of the workspace tools the agent calls (depends on setToolPermissionMode). */
  onPermissionRequest(listener: (tab: TabId, request: PermissionRequest) => void): Dispose
  respondPermission(requestId: string, decision: PermissionDecision, tab?: TabId): void
  onQuestion(listener: (tab: TabId, question: UserQuestion) => void): Dispose
  answerQuestion(requestId: string, answer: string, tab?: TabId): void
  /** MCP elicitations and other structured prompts. */
  onElicitation(listener: (tab: TabId, request: ElicitationRequest) => void): Dispose
  respondElicitation(requestId: string, action: 'accept' | 'deny' | 'dismiss', content?: Record<string, unknown>, tab?: TabId): void

  /** Request this engine's catalog and availability. Subscribe before requesting. */
  requestEngineModels(tab: TabId, engine: AgentEngine): void
  onEngineModels(listener: (tab: TabId, data: EngineModelsPayload) => void): Dispose
  /** Pass the engine to continue the same chat on another engine. Omit it to stay on the current one. */
  setModel(tab: TabId, model: string, engine?: AgentEngine): void
  onEngineSwitchProgress(listener: (tab: TabId, data: EngineSwitchProgress) => void): Dispose
  /** Also delivered on refusal, with engineNotice and no new session id. */
  onSessionRestarted(listener: (tab: TabId, data: SessionRestarted) => void): Dispose
  setEffort(tab: TabId, effort: string): void
  setToolPermissionMode(tab: TabId, mode: ToolPermissionMode): void

  /** Stores bytes in the workspace and returns the path to append to a prompt, one path per line. */
  saveAttachment(base64: string, name: string): Promise<string>
  saveImage(base64: string, mimeType: 'image/png' | 'image/jpeg'): Promise<string>

  /** Files of the workspace container. Relative paths resolve against the workspace root. */
  readonly files: {
    /** Creates one directory (`file-tree:create-dir`). An existing directory resolves with
     * `created: false`; a missing parent or a file at the path rejects (ENOENT, EEXIST). */
    createDirectory(path: string): Promise<CreatedDirectory>
  }

  /** Subagent transcripts are sent on demand: select one, then receive its entries; null stops. */
  selectSubagent(tab: TabId, agentId: string | null): void
  onSubagentEntries(listener: (entries: SubagentEntries) => void): Dispose

  /** Plugin monitors started for open sessions by the host. */
  readonly monitors: MonitorsApi

  /** MCP servers the workspace host connects for its sessions. */
  readonly mcp: McpApi

  readonly skills: SkillsApi

  readonly agents: AgentsApi

  readonly plugins: PluginsApi

  readonly hooks: HooksApi

  readonly sources: SourcesApi

  /** All of the above in one list, with the engines they run on and what they lack. */
  readonly extensions: ExtensionsApi

  readonly preview: {
    /** Last state pushed by the host, or null before the first event. */
    state(): PreviewState | null
    /** Pushed on connect and on every change (`workspace:preview-state`). */
    onState(listener: (state: PreviewState) => void): Dispose
    /** One-off read through GET /preview/state, for hosts older than the event. */
    fetchState(): Promise<PreviewState>
    unmount(): Promise<void>
  }
}
