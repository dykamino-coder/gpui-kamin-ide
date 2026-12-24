// Framework-agnostic client of one workspace host: the same socket and frame
// transport as the bundled browser UI, plus a typed facade over the channels
// an embedding chat UI needs. Raw invoke/send/on remain available for the rest
// (see the channel tables in packages/contracts/page-channels.ts and page-events.ts).
import { createBrowserSocket, type BridgeSocket, type BridgeSocketLike, type BridgeSocketOptions, type ConnectionState } from './socket'
import { createBridgeTransport, type BridgeTransport, type Dispose } from './transport'
import { sessionStorageIdentity } from './file-view'
import { deferred } from './deferred'
import { workspaceSync } from './workspace-sync'
import { mintTabId, openTab } from './tab-open'
import { hostAddresses, type HostBase } from './address'
import type { HttpFetch } from '@kamin/bridge-client/http'
import type { SubmissionApi } from '@kamin/bridge-contracts/types'
import type { SubmissionUpdate } from '@kamin/bridge-submissions'
import { workspaceHttp } from './workspace-http'
import type {
  Agent,
  AgentEngine,
  EngineModelsPayload,
  EngineSwitchProgress,
  SessionRestarted,
  BrowseProgress,
  CreatedDirectory,
  CreatedSkill,
  CreateTabOptions,
  ElicitationRequest,
  HookDraft,
  HookEntry,
  HooksByEvent,
  HookTemplate,
  HookTestResult,
  InstalledPlugin,
  JsonlEntry,
  JsonlStatus,
  Marketplace,
  MarketplacePlugin,
  MarketplaceRefresh,
  MarketplaceUpdate,
  McpActivity,
  McpCallResult,
  McpPromptInfo,
  McpRegistryResult,
  McpResourceInfo,
  McpServer,
  McpServerInput,
  McpTestResult,
  MonitorEvent,
  MonitorInfo,
  MonitorLine,
  PendingPluginHookApproval, ShownHookReview,
  PermissionDecision,
  PermissionRequest,
  PluginContents,
  PluginOptions,
  PreviewState,
  RestartResult,
  SavedSession,
  SessionActivity,
  SessionUsage,
  Skill,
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
  readonly monitors: {
    list(): Promise<MonitorInfo[]>
    log(id: string): Promise<MonitorLine[]>
    onEvent(listener: (event: MonitorEvent) => void): Dispose
  }

  /** MCP servers the workspace host connects for its sessions. */
  readonly mcp: {
    servers(): Promise<McpServer[]>
    /** False until the host has finished connecting the configured servers. */
    ready(): Promise<boolean>
    addServer(config: McpServerInput): Promise<McpServer | null>
    /** Null when the server is unknown, comes from a plugin or project file, or the new name is taken. */
    updateServer(id: string, patch: Partial<McpServerInput>): Promise<McpServer | null>
    removeServer(id: string): Promise<void>
    setServerEnabled(id: string, enabled: boolean): Promise<void>
    testServer(id: string): Promise<McpTestResult>
    oauthStatus(id: string): Promise<{ connected: boolean }>
    oauthDisconnect(id: string): Promise<{ ok: boolean }>
    resources(id: string): Promise<McpResourceInfo[]>
    readResource(id: string, uri: string): Promise<McpCallResult>
    prompts(id: string): Promise<McpPromptInfo[]>
    getPrompt(id: string, name: string, args?: Record<string, string>): Promise<McpCallResult>
    registry(): Promise<McpRegistryResult>
    onServersChanged(listener: (servers: McpServer[]) => void): Dispose
    /** Tool calls the host executes for a session, as they start and finish. */
    onActivity(listener: (tab: TabId, activity: McpActivity) => void): Dispose
  }

  readonly skills: {
    list(): Promise<Skill[]>
    /** Creates a project skill (user skill when the workspace has no project settings). */
    create(name: string, content: string): Promise<CreatedSkill>
    read(path: string): Promise<string | null>
    /** Project and user skills only. */
    remove(path: string): Promise<void>
  }

  readonly agents: {
    list(): Promise<Agent[]>
  }

  readonly plugins: {
    installed(): Promise<InstalledPlugin[]>
    contents(pluginDir: string): Promise<PluginContents | null>
    install(name: string, marketplace: string, pluginPath: string): Promise<void>
    uninstall(name: string, marketplace: string): Promise<void>
    /** `pluginId` is `<name>@<marketplace>`. */
    setEnabled(pluginId: string, enabled: boolean): Promise<RestartResult>
    options(pluginId: string): Promise<PluginOptions>
    saveOptions(pluginId: string, values: Record<string, unknown>): Promise<RestartResult>
    marketplaces(): Promise<Marketplace[]>
    /** `source` is a git URL, `owner/repo`, or a directory inside the workspace container. */
    addMarketplace(name: string, source: string, auth?: { username?: string; token?: string }): Promise<Marketplace>
    removeMarketplace(name: string): Promise<void>
    updateMarketplace(name: string): Promise<MarketplaceUpdate>
    refreshMarketplaces(): Promise<{ ok: boolean; results: MarketplaceRefresh[] }>
    browse(marketplace: string): Promise<MarketplacePlugin[]>
    onMarketplaceUpdated(listener: (update: MarketplaceRefresh) => void): Dispose
    onBrowseProgress(listener: (progress: BrowseProgress) => void): Dispose
    onHooksAwaitingApproval(listener: (pending: PendingPluginHookApproval) => void): Dispose
  }

  readonly hooks: {
    /** User hooks; positions in the result address save() and remove(). */
    list(): Promise<HooksByEvent>
    /** User, project and plugin hooks with their source. */
    listAll(cwd?: string): Promise<HookEntry[]>
    library(): Promise<HookTemplate[]>
    installTemplate(templateId: string): Promise<RestartResult>
    save(draft: HookDraft): Promise<RestartResult>
    remove(event: string, matcherIdx: number, handlerIdx: number): Promise<RestartResult>
    /** Runs the handler once against `mockPayload` without storing it. */
    test(draft: Omit<HookDraft, 'index'> & { mockPayload?: Record<string, unknown> }): Promise<HookTestResult>
    pendingPluginApprovals(owner?: string): Promise<PendingPluginHookApproval[]>
    pluginApproval(pluginId: string): Promise<{ approved: boolean; hashes: string[] }>
    /** Pass the review as it was shown: an outdated answer is refused. A bare id overwrites whatever is stored. */
    setPluginApproval(plugin: ShownHookReview | string, hashes: string[]): Promise<RestartResult>
  }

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

export function createBridgeClient(options: BridgeClientOptions = {}): BridgeClient {
  const origin = new URL(options.origin ?? location.origin).origin
  const addresses = hostAddresses(options.base, origin)
  const socketUrl = addresses.ws('/bridge')
  // The host's HTTP methods, with the page's session cookie; a passed fetch replaces the runtime's.
  const request = options.fetch
  const http = workspaceHttp({
    origin,
    ...(options.base ? { base: options.base } : {}),
    ...(request ? { fetch: ((url, init) => request(url, init as RequestInit)) as HttpFetch } : {}),
  })
  const stateListeners = new Set<(state: ConnectionState) => void>()
  let connectionState: ConnectionState = 'closed'
  let socket: BridgeSocket | undefined
  let transport: BridgeTransport | undefined
  let connected = false
  let opening: ReturnType<typeof deferred<void>> | undefined
  let tabs: Tab[] = []
  let active: TabId | null = null
  let preview: PreviewState | null = null
  // Subscriptions outlive sockets: they are re-attached to each new transport.
  const subscriptions = new Map<
    number,
    { channel: string; listener: (...args: unknown[]) => void; dispose?: Dispose }
  >()
  let nextSubscription = 0

  function on(channel: string, listener: (...args: unknown[]) => void): Dispose {
    const id = ++nextSubscription
    const entry: { channel: string; listener: (...args: unknown[]) => void; dispose?: Dispose } = { channel, listener }
    subscriptions.set(id, entry)
    entry.dispose = transport?.sub(channel, listener)
    return () => {
      entry.dispose?.()
      subscriptions.delete(id)
    }
  }
  function live(): BridgeTransport {
    if (!transport || !connected) throw new Error('Workspace disconnected; command was not sent')
    return transport
  }
  const snapshots = workspaceSync(syncId => live().snd('workspace:sync', { syncId }), options.syncTimeoutMs ?? 15_000)
  function detach(): void {
    tabs = []
    active = null
    preview = null
    const current = socket
    socket = undefined
    transport = undefined
    for (const entry of subscriptions.values()) {
      entry.dispose?.()
      entry.dispose = undefined
    }
    current?.dispose()
  }
  function setState(state: ConnectionState): void {
    if (state !== 'connected') snapshots.disconnect()
    connectionState = state
    connected = state === 'connected'
    // Terminal states: the next connect() opens a new socket (after sign-in).
    if (state === 'authentication-required' || (state === 'closed' && socket)) detach()
    if (connected) {
      opening?.resolve()
      opening = undefined
    } else if (state === 'authentication-required' || state === 'closed') {
      opening?.reject(new Error(state === 'closed' ? 'Workspace connection closed' : 'Workspace sign-in required'))
      opening = undefined
    }
    for (const listener of [...stateListeners]) {
      try {
        listener(state)
      } catch {
        /* observers cannot stop delivery */
      }
    }
  }

  // Internal state followers; registered once, re-attached with every transport.
  on('workspace:snapshot-start', (list, current) => {
    tabs = Array.isArray(list) ? structuredClone(list as Tab[]) : []
    active = typeof current === 'string' ? current : null
    snapshots.start({ tabs, active })
  })
  on('workspace:snapshot-end', snapshots.end)
  on('tab:list-changed', (list) => {
    if (Array.isArray(list)) tabs = structuredClone(list as Tab[])
  })
  // The host owns the active tab: `null` is its "no tab" (the last one closed).
  on('tab:switched', (id) => {
    if (typeof id === 'string' || id === null) active = id
  })
  on('workspace:preview-state', (state) => {
    if (state && typeof state === 'object') preview = structuredClone(state as PreviewState)
  })
  on('bridge:reconnected', () => {
    if (options.syncOnReconnect !== false) snapshots.refresh()
  })

  const client: BridgeClient = {
    get connectionState() {
      return connectionState
    },
    onConnectionState(listener) {
      stateListeners.add(listener)
      return () => {
        stateListeners.delete(listener)
      }
    },
    connect() {
      if (connected) return Promise.resolve()
      if (opening) return opening.promise
      opening = deferred<void>()
      const ready = opening.promise
      if (!socket) {
        socket = createBrowserSocket({
          url: socketUrl.href,
          createSocket: options.createSocket,
          fileViewIdentity: options.fileViewIdentity ?? sessionStorageIdentity(socketUrl),
          onState: setState,
        })
        transport = createBridgeTransport(snapshots.port(socket))
        for (const entry of subscriptions.values()) entry.dispose = transport.sub(entry.channel, entry.listener)
        socket.connect()
      }
      return ready
    },
    disconnect() {
      detach()
      setState('closed')
    },
    invoke<T>(channel: string, ...args: unknown[]) {
      try {
        return live().inv(channel, ...args) as Promise<T>
      } catch (error) {
        return Promise.reject(error)
      }
    },
    send(channel, ...args) {
      live().snd(channel, ...args)
    },
    on,

    sync: snapshots.sync,
    tabs: () => structuredClone(tabs),
    activeTabId: () => active,
    async createTab(tabOptions = {}) {
      return openTab(live(), 'tab:create', tabOptions, mintTabId(), 'The workspace did not create a session')
    },
    async resumeSession(conversationId, resumeOptions = {}) {
      const { label, ...rest } = resumeOptions
      return openTab(
        live(),
        'session:resume',
        { ...rest, conversationId, ...(label ? { sessionLabel: label } : {}) },
        mintTabId(),
        'The workspace did not resume the session',
      )
    },
    switchTab(id) {
      // Not applied here: the host may refuse it; its `tab:switched` sets it.
      live().snd('tab:switch', id)
    },
    closeTab(id) {
      live().snd('tab:close', id)
    },
    submitPrompt(tab, text, submissionId, original) {
      const args: unknown[] = [tab, text]
      if (submissionId !== undefined || original !== undefined) args.push(submissionId)
      if (original !== undefined) args.push(original)
      live().snd('pty-submit-text', ...args)
    },
    onSubmission: listener => on('session:submission', (tab, update) => listener(tab as TabId, update as SubmissionUpdate)),
    submissionAction: (...args) => live().snd('submission-action', ...args),
    escapeSession: (...args) => live().snd('session:escape', ...args),
    claimRefusalRestores: (...args) => client.invoke('submission:claim-restores', ...args),
    resolveKeptRefusal: (...args) => client.invoke('submission:resolve-kept', ...args),
    submissionDraft: (...args) => client.invoke('submission:draft', ...args),
    dismissQueued: (...args) => client.invoke('workspace:queue-dismiss', ...args),
    getWorkspaceDraft: (...args) => client.invoke('workspace:draft:get', ...args),
    updateWorkspaceDraft: (...args) => client.invoke('workspace:draft:update', ...args),
    interrupt(tab) {
      live().snd('session:interrupt', tab)
    },
    onMessageDisplay: (listener) =>
      on('jsonl-display', (tab, id, text) => listener(tab as TabId, id as string, text as string)),
    onJsonlEntries: (listener) =>
      on('jsonl-entries', (tab, entries) =>
        listener(tab as TabId, Array.isArray(entries) ? (entries as JsonlEntry[]) : []),
      ),
    onStreaming: (listener) => on('streaming-entry', (tab, entry) => listener(tab as TabId, entry as JsonlEntry)),
    onStatus: (listener) => on('jsonl-status', (tab, status) => listener(tab as TabId, status as JsonlStatus)),
    onTabsChanged(listener) {
      const notify = () => listener(structuredClone(tabs), active)
      const stops = [on('tab:list-changed', notify), on('tab:switched', notify), on('workspace:snapshot-start', notify)]
      return () => {
        for (const stop of stops) stop()
      }
    },
    onStreamingDelta: (listener) =>
      on('streaming-delta', (tab, delta) => listener(tab as TabId, delta as StreamingDelta)),
    onActivity: (listener) =>
      on('session:activity', (tab, activity) => listener(tab as TabId, activity as SessionActivity)),
    onUsage: (listener) => on('session:usage', (tab, usage) => listener(tab as TabId, usage as SessionUsage)),
    savedSessions: () => client.invoke<SavedSession[]>('session:get-saved'),

    onPermissionRequest: (listener) =>
      on('permission-request', (tab, request) => listener(tab as TabId, request as PermissionRequest)),
    respondPermission(requestId, decision, tab) {
      live().snd('permission-response', requestId, decision, ...(tab === undefined ? [] : [tab]))
    },
    onQuestion: (listener) =>
      on('ask-user-question', (tab, question) => listener(tab as TabId, question as UserQuestion)),
    answerQuestion(requestId, answer, tab) {
      live().snd('ask-user-response', requestId, answer, ...(tab === undefined ? [] : [tab]))
    },
    onElicitation: (listener) =>
      on('elicitation-request', (tab, request) => listener(tab as TabId, request as ElicitationRequest)),
    respondElicitation(requestId, action, content, tab) {
      live().snd('elicitation-response', requestId, action, ...(tab !== undefined ? [content, tab] : content ? [content] : []))
    },

    requestEngineModels(tab, engine) {
      live().snd('engine:models', tab, engine)
    },
    onEngineModels: (listener) => on('engine-models', (tab, data) => listener(tab as TabId, data as EngineModelsPayload)),
    setModel(tab, model, engine) {
      live().snd('change-model', tab, model, ...(engine === undefined ? [] : [engine]))
    },
    onEngineSwitchProgress: (listener) =>
      on('engine-switch-progress', (tab, data) => listener(tab as TabId, data as EngineSwitchProgress)),
    onSessionRestarted: (listener) =>
      on('session-restarted', (tab, data) => listener(tab as TabId, data as SessionRestarted)),
    setEffort(tab, effort) {
      live().snd('change-effort', tab, effort)
    },
    setToolPermissionMode(tab, mode) {
      live().snd('change-permission-mode', tab, mode)
    },

    saveAttachment: (base64, name) => client.invoke<string>('save-dropped-file', base64, name),
    saveImage: (base64, mimeType) => client.invoke<string>('save-clipboard-image', base64, mimeType),

    files: {
      createDirectory: (path) => client.invoke<CreatedDirectory>('file-tree:create-dir', path),
    },

    selectSubagent(tab, agentId) {
      live().snd('jsonl:subagent-select', tab, agentId)
    },
    onSubagentEntries: (listener) =>
      on('jsonl-subagent-entries', (tab, agentName, entries, agentId) =>
        listener({
          tab: tab as TabId,
          agentName: String(agentName ?? ''),
          entries: Array.isArray(entries) ? entries : [],
          ...(typeof agentId === 'string' ? { agentId } : {}),
        }),
      ),

    monitors: {
      list: () => client.invoke<MonitorInfo[]>('monitors:list'),
      log: (id) => client.invoke<MonitorLine[]>('monitors:get-log', id),
      onEvent(listener) {
        const stops = [
          on('monitor:started', (monitor) =>
            listener({ type: 'started', monitor: monitor as Extract<MonitorEvent, { type: 'started' }>['monitor'] }),
          ),
          on('monitor:output', (payload) => {
            const { id, entry } = payload as { id: string; entry: MonitorLine }
            listener({ type: 'output', id, line: entry })
          }),
          on('monitor:status', (payload) =>
            listener({
              type: 'status',
              ...(payload as { id: string; status: MonitorInfo['status']; exitCode?: number | null }),
            }),
          ),
          on('monitor:stopped', (payload) => listener({ type: 'stopped', id: (payload as { id: string }).id })),
          on('monitor:error', (payload) =>
            listener({
              type: 'error',
              ...(payload as { tabId: TabId; pluginId: string; monitorName: string; error: string }),
            }),
          ),
        ]
        return () => {
          for (const stop of stops) stop()
        }
      },
    },

    mcp: {
      servers: () => client.invoke<McpServer[]>('mcp:get-servers'),
      ready: () => client.invoke<boolean>('mcp:status'),
      addServer: (config) => client.invoke<McpServer | null>('mcp:add-server', config),
      updateServer: (id, patch) => client.invoke<McpServer | null>('mcp:update-server', id, patch),
      removeServer: (id) => client.invoke<void>('mcp:remove-server', id),
      setServerEnabled: (id, enabled) => client.invoke<void>('mcp:toggle-server', id, enabled),
      testServer: (id) => client.invoke<McpTestResult>('mcp:test-server', id),
      oauthStatus: (id) => client.invoke<{ connected: boolean }>('mcp:oauth-status', id),
      oauthDisconnect: (id) => client.invoke<{ ok: boolean }>('mcp:oauth-disconnect', id),
      resources: (id) => client.invoke<McpResourceInfo[]>('mcp:get-resources', id),
      readResource: (id, uri) => client.invoke<McpCallResult>('mcp:read-resource', id, uri),
      prompts: (id) => client.invoke<McpPromptInfo[]>('mcp:get-prompts', id),
      getPrompt: (id, name, args) => client.invoke<McpCallResult>('mcp:get-prompt', id, name, ...(args ? [args] : [])),
      registry: () => client.invoke<McpRegistryResult>('mcp:registry-list'),
      onServersChanged: (listener) =>
        on('mcp-servers-changed', (servers) => listener(Array.isArray(servers) ? (servers as McpServer[]) : [])),
      onActivity: (listener) => on('mcp-activity', (tab, activity) => listener(tab as TabId, activity as McpActivity)),
    },

    skills: {
      list: () => client.invoke<Skill[]>('skills:list'),
      create: (name, content) => client.invoke<CreatedSkill>('skills:create', name, content),
      read: (path) => client.invoke<string | null>('skills:read', path),
      remove: (path) => client.invoke<void>('skills:delete', path),
    },

    agents: {
      list: () => client.invoke<Agent[]>('agents:list'),
    },

    plugins: {
      installed: () => client.invoke<InstalledPlugin[]>('plugins:list-installed'),
      contents: (pluginDir) => client.invoke<PluginContents | null>('plugins:get-contents', pluginDir),
      install: (name, marketplace, pluginPath) => client.invoke<void>('plugins:install', name, marketplace, pluginPath),
      uninstall: (name, marketplace) => client.invoke<void>('plugins:uninstall', name, marketplace),
      setEnabled: (pluginId, enabled) => client.invoke<RestartResult>('plugins:set-enabled', pluginId, enabled),
      options: (pluginId) => client.invoke<PluginOptions>('plugins:get-options-schema', pluginId),
      saveOptions: (pluginId, values) => client.invoke<RestartResult>('plugins:save-options', pluginId, values),
      marketplaces: () => client.invoke<Marketplace[]>('plugins:list-marketplaces'),
      addMarketplace: (name, source, auth) =>
        client.invoke<Marketplace>('plugins:add-marketplace', name, source, ...(auth ? [auth] : [])),
      removeMarketplace: (name) => client.invoke<void>('plugins:remove-marketplace', name),
      updateMarketplace: (name) => client.invoke<MarketplaceUpdate>('plugins:update-marketplace', name),
      refreshMarketplaces: () =>
        client.invoke<{ ok: boolean; results: MarketplaceRefresh[] }>('plugins:refresh-all-marketplaces'),
      browse: (marketplace) => client.invoke<MarketplacePlugin[]>('plugins:browse-marketplace', marketplace),
      onMarketplaceUpdated: (listener) =>
        on('marketplaces:updated', (update) => listener(update as MarketplaceRefresh)),
      onBrowseProgress: (listener) => on('plugins:browse-progress', (progress) => listener(progress as BrowseProgress)),
      onHooksAwaitingApproval: (listener) =>
        on('plugin-hooks:awaiting-approval', (pending) => listener(pending as PendingPluginHookApproval)),
    },

    hooks: {
      list: async () => (await client.invoke<{ hooks?: HooksByEvent }>('hooks:list'))?.hooks ?? {},
      listAll: async (cwd) =>
        (await client.invoke<{ hooks?: HookEntry[] }>('hooks:list-all', ...(cwd ? [cwd] : [])))?.hooks ?? [],
      library: async () => (await client.invoke<{ templates?: HookTemplate[] }>('hooks:get-library'))?.templates ?? [],
      installTemplate: (templateId) => client.invoke<RestartResult>('hooks:install-template', templateId),
      save: (draft) => client.invoke<RestartResult>('hooks:save', draft),
      remove: (event, matcherIdx, handlerIdx) =>
        client.invoke<RestartResult>('hooks:delete', event, matcherIdx, handlerIdx),
      test: (draft) => client.invoke<HookTestResult>('hooks:test', draft),
      pendingPluginApprovals: (owner) =>
        client.invoke<PendingPluginHookApproval[]>('hooks:list-pending-plugin-approvals', ...(owner ? [owner] : [])),
      pluginApproval: (pluginId) => client.invoke<{ approved: boolean; hashes: string[] }>('hooks:get-plugin-approval', pluginId),
      setPluginApproval: (plugin, hashes) => client.invoke<RestartResult>('hooks:set-plugin-approval', ...(typeof plugin === 'string' ? [plugin, hashes]
        : [plugin.pluginId, hashes, { hooks: plugin.hooks?.map(({ hash }) => hash), approved: plugin.approvedHashes }])),
    },

    preview: {
      state: () => preview && structuredClone(preview),
      onState(listener) {
        if (preview) listener(structuredClone(preview))
        return on('workspace:preview-state', (state) => listener(state as PreviewState))
      },
      async fetchState() {
        return http.previewState()
      },
      async unmount() {
        await http.unmountPreview()
      },
    },
  }
  return client
}
