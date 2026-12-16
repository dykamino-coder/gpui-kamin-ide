import { capabilitiesOf } from '../../../../server/src/shared/engine-capabilities'
import {
  CLOSED_WARNING,
  type ConversationIdentity,
  RETURNED_BY_ESCAPE,
  SessionCore,
  ConfigHandshake,
  type CoreHost,
  type SessionLink,
  type SubmissionDesk,
  type SubmissionAction,
  historyStart,
  sessionEndpoint,
  sessionStartFrame,
  type HistoryCursor,
} from '@kamin/bridge-client'
import {
  ConversationDeletion,
  DELETION_TIMEOUT_MS,
  TabElicitations,
  TabMcpCalls,
  type DeletionResult,
  type McpCallsPort,
  type McpEnding,
} from '@kamin/bridge-client/host'
import { closeResumeChoice, offerResumeChoice } from './resume-notice'
import { ReconnectResync } from '@kamin/bridge-client/host'
import { hostStartFields } from './session-start-fields'
import { ipcMain, type BrowserWindow } from '@kaminide/host-compat'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { RESUME_NOT_FOUND } from '../../../../webview/shared/resume-not-found'
import { hasAgentCalls } from '../../../../webview/shared/tools-projection'
import { draftOf } from '../../../../webview/shared/workspace-draft'
import { recordConversationIdentity } from '../../incident-diagnostics'
import { isChatStoredEntry } from '@kamin/bridge-client'
import type { ClientMessage, ServerMessage } from '../../shared/mcp-protocol'
import { SessionTodos } from '../../shared/session-todos'
import type {
  AgentEngine,
  AgentEngineInfo,
  ConnectionConfig,
  ConnectionState,
  PermissionDecision,
} from '../../shared/types'
import { KNOWN_ENGINES, LEGACY_ENGINE, undescribedEngine } from '../../shared/types'
import type { HostToolCatalog } from '../mcp/host-declaration'
import { PermissionManager } from '../mcp/permission-manager'
import { backgroundShellSnapshot, disposeBackgroundShells, stopBackgroundShellForOwner } from '../mcp/tools/shell'
import { showOwnedNotice, tabConditionOwner } from '../notifications/toast-window'
import { publishQuestionUndelivered } from '../question-undelivered'
import { refreshComponents } from '../sync/sync-client'
import type { HistoryRange } from './chat-history-store'
import { ChatHistoryStore } from './chat-history-store'
import { ClientCommands } from './client-commands'
import { CommandReporter } from './command-reporter'
import { nextState, peerClosedState, retryingState, terminalClose, toRendererConnectionState, type ExtendedConnectionState as HostConnectionState } from '@kamin/bridge-client/host'
import { FrameIdentity } from '@kamin/bridge-client/host'
import { handleServerMessage } from './handle-server-message'
import { createHandlerCtx, type HandlerCtxHost } from './handler-ctx'
import { LiveStreamCache } from '@kamin/bridge-client/host'
import {
  outcomeActivity, handleHookExecute as runHookExecute,
  handleMcpCall as runMcpCall, tabWorkingDirectory,
  type McpCallCtx, type PendingMcpExecution
} from './mcp-call-pipeline'
import { mcpExecutorJournal } from './mcp-executor-journal'
import { MCP_RESULT_LIMITS, McpResultOutbox, type McpOutcome } from './mcp-result-outbox'
import { McpTaskExecutor } from '@kamin/bridge-client/host'
import { RefusalRestores, type RefusalRestore } from './refusal-restores'
import { SessionActivity } from '@kamin/bridge-client/host'
import { waitForSessionClosed } from './session-close'
import { SessionHelpSnapshots } from './session-help-snapshots'
import { SessionIdleTracker } from '@kamin/bridge-client/host'
import { relayQuestions, sessionSocket } from './session-socket'
import { TabEngine } from './tab-engine'
import type { PermissionSelection } from './tab-permissions'
import { TabPermissions } from './tab-permissions'
import { TerminalDrawnRelay } from '@kamin/bridge-client/host'
import { type DownloadResult } from './transcript-download'
import { socketError } from './transport-error'

/** How much of the local copy is painted before the network answers. The chat
 *  windows ~150 rows and grows on scroll, so a couple of thousand records is
 *  already more than the first screens need. */
const MIRROR_PAINT_RECORDS = 200

import type { WorkspacePermissionMode } from '../../shared/types'
export type PermissionMode = WorkspacePermissionMode

export type { ExtendedStatus } from '@kamin/bridge-client/host'
/** This tab's connection state; the transport failure is an allowlisted label. */
export type ExtendedConnectionState = HostConnectionState<NonNullable<ConnectionState['transportFailure']>>

// The supervising kamin-host owns the cross-respawn generation and injects it
// into every child. A local sequence orders replacement managers created inside
// one healthy child without depending on wall-clock time.
const parsedHostGeneration = Number.parseInt(process.env.KAMIN_EXTHOST_GENERATION ?? '0', 10)
const CONNECTION_AUTHORITY_GENERATION =
  Number.isSafeInteger(parsedHostGeneration) && parsedHostGeneration >= 0 ? parsedHostGeneration : 0
let lastConnectionAuthoritySequence = 0

export type { DeletionResult } from '@kamin/bridge-client/host'

export class ConnectionManager {
  private readonly history: ChatHistoryStore
  private readonly tabEngine: TabEngine
  private readonly permissions: TabPermissions
  private readonly frameIdentity = new FrameIdentity()
  private disposed = false
  private helpSnapshots = new SessionHelpSnapshots()
  private restores = new RefusalRestores()
  /** The session protocol: link, desk, conversation identity, held refusals (@kamin/bridge-client). */
  private readonly core: SessionCore<WebSocket, ServerMessage>
  private get link(): SessionLink<WebSocket, ServerMessage> {
    return this.core.link
  }
  private get desk(): SubmissionDesk {
    return this.core.desk
  }
  private get identity(): ConversationIdentity {
    return this.core.identity
  }
  private get handoffWait() {
    return this.core.handoffWait
  }
  // The server holds this chat's CLI while its console output is not drawn;
  // the views report what they drew, the server hears the slowest view.
  private drawnRelay = new TerminalDrawnRelay<unknown>((total) => this.send({ type: 'session:drawn', total }))
  // Keep server ids intact across replay. Tab metadata can change between requests.
  static lastTree: unknown[] | null = null
  static enrichTree: ((tree: unknown[]) => unknown[]) | null = null
  static currentTree(): unknown[] | null {
    return this.lastTree && this.enrichTree ? this.enrichTree(this.lastTree) : this.lastTree
  }
  static onWorkspacePermission: ((tabId: string, mode: WorkspacePermissionMode) => void) | null = null
  static onSessionInfo: ((tabId: string, effort?: string, model?: string) => void) | null = null
  // The server told this tab the user's main agent (agent:preferences).
  static onAgentPreferences: ((tabId: string, engine: AgentEngine) => void) | null = null
  // Optional callback when session title arrives from server
  static onSessionTitle: ((tabId: string, title: string) => void) | null = null
  // When conversationId is discovered (session saving); `continues`: the identity of this chat it takes over
  static onConversationId: ((tabId: string, conversationId: string | null, continues?: string) => void) | null = null
  // A conversation the server started in this tab while the tab kept its own
  // identity (INC-2026-0070 hold): record it in history without rebinding the tab.
  static onDetachedConversation: ((tabId: string, conversationId: string) => void) | null = null
  // Optional callback when session is authenticated — used to send external tool schemas
  static onAuthenticated: ((connection: ConnectionManager) => void) | null = null
  // Optional callback to get external MCP tool schemas for session:create
  static getExternalToolSchemas:
    | (() => Array<{
        name: string
        description: string
        inputSchema: Record<string, unknown>
      }>)
    | null = null
  // The user's standing instructions for the current token. Read at session
  // start (create AND resume — a resume respawns the CLI, so it must carry them
  // too) and APPENDED server-side to the technical system prompt. A hook rather
  // than a config field so an edit applies to the next session without
  // rebuilding the connection.
  static getBasePrompt: ((cwd?: string) => string) | null = null
  // Optional gate resolved once the external MCP servers have settled (connected
  // or failed), bounded so a hung server can't stall session start. Awaited
  // BEFORE session:create/resume so the CLI's initial context already carries the
  // full external tool set — otherwise stdio servers finish connecting a few
  // seconds AFTER the session prompt is built, push the tool count past the CLI's
  // deferred-tools threshold, and the CLI yanks already-active tools out of the
  // set mid-turn (a `deferred_tools_delta` the model reads as "Read disconnected").
  // Resolves instantly once the initial discovery is done, so only the first
  // session after a cold launch pays the wait.
  static whenExternalToolsReady: (() => Promise<void>) | null = null
  // What this host can execute (built-in tools, platform, place). Sent with
  // session:create/resume so the server serves exactly these tools and words
  // its instructions for this host; unset → the server's legacy full set.
  static hostTools?: HostToolCatalog
  private sessionHost?: HostToolCatalog['current']
  // Notification hooks — fired so main/index.ts can spawn background-toast
  // mini-windows when the user is not looking at the main window.
  static onElicitationRequest:
    ((tabId: string, payload: { requestId: string; toolName: string; message: string }) => void) | null = null
  static onElicitationResolved: ((tabId: string, requestId: string) => void) | null = null
  static onSessionIdle: ((tabId: string, title: string) => void) | null = null
  // VSIX: per-tab connection status + working state → mirrored onto the owning
  // KaminIDE session's metadata (status dot) by SessionsBridge.
  static onStatus: ((tabId: string, status: ConnectionState['status']) => void) | null = null
  static onActivity: ((tabId: string, working: boolean, hookDriven: boolean) => void) | null = null
  /** The link's socket; assigning adopts an already open socket (handover, tests). */
  private get ws(): WebSocket | null {
    return this.link.socket
  }
  private set ws(socket: WebSocket | null) {
    this.link.adopt(socket)
  }
  private state: ExtendedConnectionState = { status: 'disconnected' }
  private readonly stateAuthority = randomUUID()
  private readonly stateAuthorityGeneration = CONNECTION_AUTHORITY_GENERATION
  private readonly stateAuthoritySequence = ++lastConnectionAuthoritySequence
  /** Orders every state publication for this tab across async WS callbacks. */
  private stateRevision = 0
  prepareHookSnapshot?: () => Promise<boolean>
  /** The hook upload of a session start (@kamin/bridge-client). */
  private readonly hooks = new ConfigHandshake<WebSocket>({
    prepare: () => this.prepareHookSnapshot!(),
    changed: () => {
      this.stateRevision++
      this.publishState()
    },
    socket: () => this.ws,
    current: (sock) => this.ws === sock && sock.readyState === WebSocket.OPEN,
    send: (frame) => this.sendRaw(frame),
  })
  private config: ConnectionConfig
  private window: BrowserWindow

  // The identity state lives in `identity`; these accessors keep the names the
  // rest of this class and its tests use.
  private get conversationId(): string | null {
    return this.identity.conversationId
  }
  private set conversationId(id: string | null) {
    this.identity.conversationId = id
  }
  private get pendingNewConversation(): boolean {
    return this.identity.pendingNewConversation
  }
  private set pendingNewConversation(value: boolean) {
    this.identity.pendingNewConversation = value
  }
  private get identityHold(): { pendingId: string | null } | null {
    return this.identity.hold
  }
  private set identityHold(value: { pendingId: string | null } | null) {
    this.identity.hold = value
  }
  private readonly resync = new ReconnectResync()

  private todos = new SessionTodos()
  private sessionEndProtocol = false
  private readonly commands: ClientCommands
  /** The session's tool calls until each outcome is delivered (@kamin/bridge-client). */
  private readonly mcp: TabMcpCalls<PendingMcpExecution, McpOutcome, PermissionDecision> = new TabMcpCalls(this.mcpPort())
  private get pendingMcpCalls() {
    return this.mcp.calls
  }
  private get pendingPermissions() {
    return this.mcp.permissions
  }
  private get mcpSessionId(): string | null {
    return this.mcp.sessionId
  }
  private set mcpSessionId(id: string | null) {
    this.mcp.sessionId = id
  }
  private get mcpTaskOwner(): string | undefined {
    return this.mcp.owner
  }
  private set mcpTaskOwner(owner: string | undefined) {
    this.mcp.owner = owner
  }
  private readonly mcpResults = new McpResultOutbox((frame, bytes) => {
    if (this.ws?.readyState !== WebSocket.OPEN || this.ws.bufferedAmount + bytes > MCP_RESULT_LIMITS.frameBytes)
      return false
    this.ws.send(frame)
    return true
  })
  /** The questions this session asked and the person has not answered yet. */
  private readonly elicitations = new TabElicitations({
    send: (frame) => this.trySend(frame),
    asked: (question) => ConnectionManager.onElicitationRequest?.(this.tabId, question),
    resolved: (requestId) => {
      ConnectionManager.onElicitationResolved?.(this.tabId, requestId)
      try {
        this.window.webContents.send('elicitation-resolved', this.tabId, { requestId })
      } catch {
        // A detached view reconciles its cards on its next catch-up.
      }
    },
    undelivered: (requestId) => publishQuestionUndelivered(this.window, this.tabId, requestId, 'elicitation'),
  })
  private readonly deletion = new ConversationDeletion({
    ready: () => this.ws?.readyState === WebSocket.OPEN && this.state.status === 'authenticated',
    request: (conversationId) => this.sendRaw({ type: 'session:delete-data', conversationId }),
  })
  get lastUsage(): ChatHistoryStore['lastUsage'] { return this.history.lastUsage }
  set lastUsage(value: ChatHistoryStore['lastUsage']) { this.history.lastUsage = value }

  private idleTracker: SessionIdleTracker
  get cachedJsonlEntries(): ChatHistoryStore['cachedJsonlEntries'] { return this.history.cachedJsonlEntries }
  set cachedJsonlEntries(value: ChatHistoryStore['cachedJsonlEntries']) { this.history.cachedJsonlEntries = value }
  get cachedSubagentEntries(): ChatHistoryStore['cachedSubagentEntries'] { return this.history.cachedSubagentEntries }
  set cachedSubagentEntries(value: ChatHistoryStore['cachedSubagentEntries']) { this.history.cachedSubagentEntries = value }
  get jsonlKeys(): ChatHistoryStore['jsonlKeys'] { return this.history.jsonlKeys }
  get chatWindow(): ChatHistoryStore['chatWindow'] { return this.history.chatWindow }
  get toolOrder(): ChatHistoryStore['toolOrder'] { return this.history.toolOrder }
  set toolOrder(value: ChatHistoryStore['toolOrder']) { this.history.toolOrder = value }
  get cachedJsonlStatus(): ChatHistoryStore['cachedJsonlStatus'] { return this.history.cachedJsonlStatus }
  set cachedJsonlStatus(value: ChatHistoryStore['cachedJsonlStatus']) { this.history.cachedJsonlStatus = value }
  get lastSegmentIndex(): ChatHistoryStore['lastSegmentIndex'] { return this.history.lastSegmentIndex }
  set lastSegmentIndex(value: ChatHistoryStore['lastSegmentIndex']) { this.history.lastSegmentIndex = value }
  get streams(): ChatHistoryStore['streams'] { return this.history.streams }
  get batcher(): ChatHistoryStore['batcher'] { return this.history.batcher }
  set batcher(value: ChatHistoryStore['batcher']) { this.history.batcher = value }
  private get permissionMode(): TabPermissions['permissionMode'] { return this.permissions.permissionMode }
  private set permissionMode(value: TabPermissions['permissionMode']) { this.permissions.permissionMode = value }
  get permissionChoice(): TabPermissions['permissionChoice'] { return this.permissions.permissionChoice }
  set permissionChoice(value: TabPermissions['permissionChoice']) { this.permissions.permissionChoice = value }
  get permissionResetNotice(): TabPermissions['permissionResetNotice'] { return this.permissions.permissionResetNotice }
  set permissionResetNotice(value: TabPermissions['permissionResetNotice']) { this.permissions.permissionResetNotice = value }
  get appliedPermissionChoice(): TabPermissions['appliedPermissionChoice'] { return this.permissions.appliedPermissionChoice }
  set appliedPermissionChoice(value: TabPermissions['appliedPermissionChoice']) { this.permissions.appliedPermissionChoice = value }
  private readonly activity = new SessionActivity()
  private hibernating = false
  private permissionManager = new PermissionManager()

  private tabId: string
  get lastModel(): TabEngine['lastModel'] { return this.tabEngine.lastModel }
  set lastModel(value: TabEngine['lastModel']) { this.tabEngine.lastModel = value }
  get lastEffort(): TabEngine['lastEffort'] { return this.tabEngine.lastEffort }
  set lastEffort(value: TabEngine['lastEffort']) { this.tabEngine.lastEffort = value }
  private settingsDir: string | null = null
  get download(): ChatHistoryStore['download'] { return this.history.download }
  get mirror(): ChatHistoryStore['mirror'] { return this.history.mirror }
  set mirror(value: ChatHistoryStore['mirror']) { this.history.mirror = value }
  get mirrorHead(): ChatHistoryStore['mirrorHead'] { return this.history.mirrorHead }
  set mirrorHead(value: ChatHistoryStore['mirrorHead']) { this.history.mirrorHead = value }

  constructor(
    config: ConnectionConfig,
    window: BrowserWindow,
    tabId: string,
    conversationId?: string,
    restoredPermission?: unknown,
    restoredSelection?: unknown,
  ) {
    this.config = config
    this.window = window
    this.tabId = tabId
    this.permissions = new TabPermissions({
      autoAskStoredWithoutOrigin: engine => capabilitiesOf(engine)?.autoAskStoredWithoutOrigin === true,
      port: { send: msg => this.trySend(msg), sessionId: () => this.getSessionId(), engine: () => this.getEngine(),
        window: () => this.window, tabId: () => this.tabId, publishState: () => this.publishState() },
      authenticated: () => this.state.status === 'authenticated', engineModes: () => this.engineModes(),
      engines: () => ConnectionManager.engines, conversationId: () => this.conversationId,
      sendRaw: msg => this.sendRaw(msg), pendingMcpCalls: this.pendingMcpCalls, pendingPermissions: this.pendingPermissions,
      workspaceChanged: mode => ConnectionManager.onWorkspacePermission?.(this.tabId, mode),
      infoChanged: () => ConnectionManager.onSessionInfo?.(this.tabId),
    }, config, restoredPermission, restoredSelection)
    const manager = this
    this.tabEngine = new TabEngine({
      legacyEngine: LEGACY_ENGINE, knownEngines: KNOWN_ENGINES,
      port: this.permissions.host.port, permissions: this.permissions,
      get config() { return manager.config }, set config(value) { manager.config = value },
      authenticated: () => this.state.status === 'authenticated', socketOpen: () => this.ws?.readyState === WebSocket.OPEN,
      identityHeld: () => !!this.identityHold, pendingNewConversation: () => this.pendingNewConversation,
      conversationId: () => this.conversationId, engines: () => ConnectionManager.engines,
      basePrompt: () => ConnectionManager.getBasePrompt?.(this.config.cwd), entries: () => this.cachedJsonlEntries,
      infoChanged: (effort, model) => ConnectionManager.onSessionInfo?.(this.tabId, effort, model),
    }, config)
    this.history = new ChatHistoryStore({
      port: this.permissions.host.port, permissions: this.permissions,
      state: () => this.state, conversationId: () => this.conversationId, identityHeld: () => !!this.identityHold,
      disposed: () => this.disposed, rendererMuted: () => this.rendererMuted, socket: () => this.ws,
      todos: () => this.todos, sendRaw: msg => this.sendRaw(msg), currentTree: () => ConnectionManager.currentTree(),
      replayHandoff: () => this.desk.handoff.replay(),
    })
    this.commands = new ClientCommands(
      tabId,
      (event, value) => window.webContents.send(event, tabId, value),
      () => this.commandReporter.changed(),
    )
    if (conversationId) this.todos = new SessionTodos(() => this.cachedJsonlEntries)
    this.core = new SessionCore(this.coreHost(), sessionSocket, conversationId ?? null, (entry) =>
      recordConversationIdentity(this.tabId, entry))
    this.idleTracker = new SessionIdleTracker((rawTitle) => {
      this.retryPermissionChoice()
      ConnectionManager.onSessionIdle?.(this.tabId, rawTitle)
    })
  }
  get engine(): TabEngine['engine'] { return this.tabEngine.engine }
  set engine(value: TabEngine['engine']) { this.tabEngine.engine = value }
  get pendingModel(): TabEngine['pendingModel'] { return this.tabEngine.pendingModel }
  set pendingModel(value: TabEngine['pendingModel']) { this.tabEngine.pendingModel = value }
  get chosenModel(): TabEngine['chosenModel'] { return this.tabEngine.chosenModel }
  set chosenModel(value: TabEngine['chosenModel']) { this.tabEngine.chosenModel = value }

  private rendererMuted = false
  private rendererShown = false

  /** First reveal pulls its snapshot. A returning tab may have missed only live text. */
  setRendererMuted(muted: boolean): void {
    const returning = !muted && this.rendererMuted && this.rendererShown
    const behind = !muted && this.batcher.takeWithheld()
    this.rendererMuted = muted
    this.batcher.setMuted(muted)
    if (muted) return
    this.rendererShown = true
    const withheld = this.streams.takeWithheld()
    if (returning && behind) this.replayJsonlToRenderer()
    else if (returning) for (const entry of withheld) this.window.webContents.send('streaming-entry', this.tabId, entry)
  }
  getLastModel(): string | null { return this.tabEngine.getLastModel() }
  getTabId(): string {
    return this.tabId
  }
  getSettingsDir(): string | null {
    return this.settingsDir
  }
  get claudePermissions(): TabPermissions['claudePermissions'] { return this.permissions.claudePermissions }
  set claudePermissions(value: TabPermissions['claudePermissions']) { this.permissions.claudePermissions = value }
  get codexCollaboration(): TabPermissions['codexCollaboration'] { return this.permissions.codexCollaboration }
  set codexCollaboration(value: TabPermissions['codexCollaboration']) { this.permissions.codexCollaboration = value }
  changeClaudePermissionMode(mode: string, sessionId: string): void { return this.permissions.changeClaudePermissionMode(mode, sessionId) }
  changeCodexCollaboration(mode: string, sessionId: string): void { return this.permissions.changeCodexCollaboration(mode, sessionId) }
  getWorkspacePermission(): PermissionMode { return this.permissions.getWorkspacePermission() }
  setPermissionMode(value: string): boolean { return this.permissions.setPermissionMode(value) }
  selectPermissionMode(value: string, workspaceOnly = false): boolean { return this.permissions.selectPermissionMode(value, workspaceOnly) }
  permissionPending(): boolean { return this.permissions.permissionPending() }
  private retryPermissionChoice(): void { return this.permissions.retryPermissionChoice() }
  getPermissionSelection(): PermissionSelection | undefined { return this.permissions.getPermissionSelection() }
  finishPlanMode(nativeExit = false): void { return this.permissions.finishPlanMode(nativeExit) }
  permissionNotice(): any[] { return this.permissions.permissionNotice() }

  getSessionId(): string | undefined {
    return this.state.sessionId
  }

  /** The CLI conversation id — also the JSONL's basename on the server, so a
   *  download can name its file WITHOUT first fetching the transcript. */
  getConversationId(): string | null {
    return this.conversationId
  }

  /** True while the server runs a fresh conversation the tab has not adopted. */
  isIdentityHeld(): boolean {
    return this.identityHold !== null
  }

  /**
   * Initiate WebSocket connection to server. On open, sends session:create
   * with auth token (or session:resume when we have a previous conversationId).
   */
  connect(): void {
    this.core.connect()
  }

  /** This tab's side of the session protocol: how its states, notices and records show. */
  private coreHost(): CoreHost<WebSocket, ServerMessage> {
    // The tab id is assigned after field initialisers: read it when logging.
    const manager = this
    const reset = () => {
      if (this.mirror) void this.mirror.close()
      this.mirror = null
      this.mirrorHead = null
    }
    return {
      get label() {
        return `tab ${manager.tabId}`
      },
      endpoint: () => sessionEndpoint(this.config.serverUrl),
      connect: () => this.connect(),
      disposed: () => this.disposed,
      sessionId: () => this.state.sessionId,
      authenticated: () => this.state.status === 'authenticated',
      connecting: () => this.setState({ status: 'connecting', transportFailure: this.state.transportFailure }),
      socketError: (error) => this.setState(socketError(error)),
      opened: (sock) => (relayQuestions(sock, this.tabId), this.socketOpened(sock)),
      start: (sock) => void this.startSession(sock),
      dispatch: (msg) => this.dispatchMessage(msg),
      socketClosed: () => this.download.dispose(),
      disconnected: () => this.setState({ status: 'disconnected' }),
      peerClosed: (code, reason) => this.setState(peerClosedState(code, reason, this.state)),
      retrying: (plan) => this.setState(retryingState(plan, this.state)),
      mayRedial: () => !!this.config.token,
      terminal: terminalClose,
      tick: () => this.announceExecutor(),
      showHeld: (error) => this.setState({ status: 'error', error }),
      showParked: (identityHeld) =>
        this.setState({ status: 'error', resumeNotFound: identityHeld, error: 'Resume keeps failing — choose Retry or Start new conversation' }),
      showNotFound: () => this.setState({ status: 'error', resumeNotFound: true, error: RESUME_NOT_FOUND }),
      // An explicit way out instead of silently rebinding the tab (resume-notice.ts).
      offerChoice: (reason) =>
        offerResumeChoice(this.tabId, reason, {
          startNew: () => this.chooseNewConversation(),
          retry: () => this.retryStoredConversation(),
        }),
      closeChoice: () => closeResumeChoice(this.tabId),
      leavingConversation: () => {
        this.unsentEffort = undefined
        this.unsentPick = null
      },
      conversationReset: (kind) => {
        // The new session's records must not land in the stored conversation's
        // mirror file. close(), not reset(): the stored local copy stays intact.
        reset()
        if (kind === 'not-found') return
        this.todos = this.todos.nextSession()
        if (kind === 'started-new') {
          ConnectionManager.onConversationId?.(this.tabId, null)
          this.window.webContents.send('jsonl-status', this.tabId, { status: 'searching', compacted: true })
          this.window.webContents.send('bridge:console-reset', this.tabId)
          return
        }
        this.unsentEffort = undefined
        this.unsentPick = null
        this.clearJsonlCache()
        this.lastSegmentIndex = null
        this.batcher.clear()
        // An initially empty transcript may never emit a compacted status.
        // Identity adoption is itself the boundary, before deferred records.
        this.window.webContents.send('jsonl-status', this.tabId, { status: 'searching', compacted: true })
      },
      adopted: () => this.ensureMirror(),
      detached: (id) => ConnectionManager.onDetachedConversation?.(this.tabId, id),
      disconnect: (opts) => this.disconnect(opts),
      rebinding: () => {
        this.hibernating = false
      },
      desk: {
        emit: (update) => this.window.webContents.send('session:submission', this.tabId, update),
        keep: (id, text, drafts) =>
          this.restores.note(
            id,
            drafts.map((draft) => draftOf(draft)).find(Boolean) ?? { draft: { text, attachments: [] }, unrestored: [] },
          ),
        resubmit: (text, id, original) => void this.submitText(text, id, original),
        closed: () => this.disposed,
        ready: () => this.state.status === 'authenticated' && this.ws?.readyState === WebSocket.OPEN,
      },
    }
  }

  private socketOpened(sock: WebSocket): void {
    // The server counts console output per connection.
    this.drawnRelay.reset()
    this.setState({ status: 'connected' })
    // Suppress the "Session finished" toast for the attach-replay window: the
    // server resends cached status (possibly a stale isWorking:true) right after
    // open, whose working→idle would otherwise fire a bogus toast on session open.
    this.idleTracker.armSettle()
    if (this.resync.opened()) {
      try { this.window.webContents.send('bridge:reconnected') } catch { /* window gone */ }
    }
    // Defer session:create/resume until the external MCP servers have settled
    // so the CLI's initial tool set is complete (see whenExternalToolsReady).
    // The gate is bounded and resolves instantly on a warm start / reconnect,
    // so this never actually waits except on the first cold-launch session.
    void this.startSession(sock)
    void import('../mcp/tools/shell-prewarm').then(m => {
      if (this.ws === sock) return m.prewarmShellTools()
    }).catch(() => {})
  }

  /** Send the initial session:create/resume once external MCP tools are ready,
   *  so the CLI builds its context with the complete tool set (no mid-turn
   *  deferred-tools churn). Bounded wait — instant on warm start / reconnect. */
  private async startSession(sock: WebSocket): Promise<void> {
    const catalog = ConnectionManager.hostTools
    const discovery = catalog?.prepare()
    try { await ConnectionManager.whenExternalToolsReady?.() } catch { /* proceed with whatever connected */ }
    if (discovery) await discovery
    if (this.ws !== sock || sock.readyState !== WebSocket.OPEN) return
    // A reopened chat does not wait for the hook upload: the server shows its
    // history at once and starts the CLI after `session:config-ready`.
    const configPending = !!this.prepareHookSnapshot && !!this.conversationId && !this.pendingNewConversation
    if (configPending) this.hooks.await(sock)
    // Warm tabs and reconnects can enter here without TabManager's initial
    // upload. Its successful sync is debounced; a failed upload gets a retry.
    else if (this.prepareHookSnapshot) {
      const ready = await this.prepareHookSnapshot().catch(() => false)
      if (this.ws !== sock || sock.readyState !== WebSocket.OPEN) return
      this.hooks.synced(ready)
    }
    const host = catalog?.current
    // The chat paints its mirror independently. A delta alone cannot seed the Agents panel.
    const cold = this.cachedJsonlEntries.length === 0
    const resume = this.conversationId && !this.pendingNewConversation && !(cold && this.stateAuthorityGeneration > 1)
    const cursor = resume ? await this.getMirrorCursor() : null
    const needsPage = cold && cursor && hasAgentCalls(await this.mirror?.readTail(MIRROR_PAINT_RECORDS, isChatStoredEntry) ?? [])
    // A reconnect may have swapped the socket during the reads.
    if (this.ws !== sock || sock.readyState !== WebSocket.OPEN) return
    this.sessionHost = host
    const basePrompt = ConnectionManager.getBasePrompt?.(this.config.cwd) ?? ''
    const shared = hostStartFields(basePrompt, ConnectionManager.getExternalToolSchemas?.() ?? [], host)
    this.identity.starting()
    const policyFields = { ...this.permissions.startFields(), ...this.tabEngine.startFields() }
    const { token, cwd } = this.config
    const resumeId = this.identity.resumeTarget()
    if (resumeId) {
      this.sendRaw(sessionStartFrame({ token, cwd, conversationId: resumeId, history: historyStart(cursor, !!needsPage), fields: {
        ...policyFields,
        ...(configPending ? { configPending: true as const, configOnAttach: true as const }
          : this.prepareHookSnapshot ? this.hooks.fields() : {}),
        ...shared,
      } }))
    } else {
      this.sendRaw(sessionStartFrame({ token, cwd, previousSessionId: this.core.authenticatedSessionId, fields: {
        ...policyFields,
        ...(this.prepareHookSnapshot ? this.hooks.fields() : {}),
        ...shared,
      } }))
    }
    this.link.armEstablish()
  }

  private publishState(state = this.getState()): void {
    this.window.webContents.send('connection-state-changed', this.tabId, state)
    ConnectionManager.onStatus?.(this.tabId, state.status)
  }

  private noteSessionExit(): void {
    this.core.exited()
  }

  private noteIdentityConfirmed(): void {
    this.core.confirmed()
  }

  private adoptConversationId(id: string, revision?: number, sessionId?: string): boolean {
    return this.core.adopt(id, revision, sessionId)
  }

  /** Explicit user choice: bind this tab to a new conversation. */
  chooseNewConversation(): void {
    this.core.chooseNewConversation()
  }

  /** Explicit user choice: resume the stored conversation again. */
  retryStoredConversation(): void {
    this.core.retryStoredConversation()
  }

  private readonly commandReporter = new CommandReporter(
    () => !this.disposed && this.state.status === 'authenticated' ? this.state.sessionId : undefined,
    () => {
      const calls: { id: string; output: string }[] = []
      for (const [id, call] of this.pendingMcpCalls) {
        if (call.taskOwner && call.taskOwner !== this.mcpTaskOwner) continue
        calls.push({ id, output: call.output?.last() ?? '' })
        if (calls.length === 128) break
      }
      return { calls, shells: backgroundShellSnapshot(this.tabId, this.mcpTaskOwner) }
    },
    report => this.send({ type: 'commands:report', report }),
  )
  private reportCommands(force = false): void { this.commandReporter.report(force) }

  private announceExecutor(): void {
    this.mcp.announce()
  }

  /** What TabMcpCalls needs from this tab: the socket, the executor journal, the tools and the activity view. */
  private mcpPort(): McpCallsPort<PendingMcpExecution, McpOutcome> {
    const manager = this
    const activity = (requestId: string, call: PendingMcpExecution, ending: McpEnding<McpOutcome>) =>
      this.window.webContents.send('mcp-activity', this.tabId, {
        requestId,
        toolName: call.toolName,
        input: call.input,
        timestamp: Date.now(),
        ...('type' in ending ? outcomeActivity(ending) : ending),
      })
    return {
      send: (frame) => this.send(frame as ClientMessage),
      sendNow: (frame) => {
        if (!this.ws || this.ws.readyState !== 1) return false
        this.ws.send(JSON.stringify(frame))
        return true
      },
      socket: () => this.ws,
      authenticated: () => this.state.status === 'authenticated',
      hibernating: () => this.hibernating,
      get results() {
        return manager.mcpResults
      },
      executor: () => this.taskExecutor,
      existingExecutor: () => this.executor,
      announce: () => this.announceExecutor(),
      run: (offer) => runMcpCall(this.mcpCallCtx(), offer as Parameters<typeof runMcpCall>[1]),
      activity,
      commandsChanged: () => this.commandReporter.changed(),
      deliveryFailed: () => this.reportMcpDeliveryFailure(),
      nextSession: () => {
        this.todos = this.todos.nextSession()
      },
      shells: {
        snapshot: (owner) => backgroundShellSnapshot(this.tabId, owner),
        stop: (owner, id) => void stopBackgroundShellForOwner(this.tabId, owner, id),
      },
      warn: (message, error) => console.warn(message, error),
    }
  }
  /** Manual reconnect: a live session first hands off its queued messages. */
  reconnect(): void {
    this.core.reconnect()
  }

  /** End the session for good, handing its queue to the next one first. */
  disconnectForRebind(): void {
    this.core.disconnectForRebind()
  }

  disconnect(opts: { endSession?: boolean; linger?: boolean; acknowledged?: boolean } = {}): void {
    this.download.dispose()
    const terminal = opts.endSession || this.disposed
    let waitingForClose = false
    this.link.halt()
    this.hibernating = false

    if (this.ws && opts.endSession && !opts.acknowledged && this.ws.readyState === WebSocket.OPEN) {
      let sent = true
      try {
        if (!this.handoffWait) this.ws.send(JSON.stringify({ type: 'session:end' }))
      } catch {
        sent = false
      }
      // Continue the relay until the server acknowledges all SessionEnd work.
      if (sent && this.sessionEndProtocol && opts.linger !== false) {
        const ctx = this.mcpCallCtx()
        const mirror = this.mirror
        const mirrorHead = this.mirrorHead
        waitingForClose = true
        waitForSessionClosed(this.link.release()!, (msg, send) => runHookExecute({ ...ctx, send }, msg),
          (msg) => {
            const entry = msg as { type?: string; entries?: { _pos?: number; uuid?: string }[] }
            if (entry.type === 'jsonl:entries' && entry.entries && mirrorHead) void mirror?.append(entry.entries, mirrorHead)
          }, () => { void mirror?.close() }, this.handoffWait?.sessionId)
      }
    }
    // The link stops hearing the socket before closing it, so its close does not
    // reconnect. The transport keeps its own error listener: close() of a
    // CONNECTING socket emits 'error', which must never reach the process
    // (uncaughtException, "Extension crashed" on the warm-pool start race).
    this.link.teardown()

    // A temporary disconnect still owes the renderer its final entries.
    if (this.disposed && opts.endSession) this.batcher.clear()
    else {
      this.batcher.flushMain()
      this.batcher.flushSubagent()
    }

    // A transient disconnect keeps the mirror. SessionEnd owns it until its last write.
    if (terminal && !waitingForClose) void this.mirror?.close()
    // Висящий idle-debounce умирает вместе с сессией: иначе тост «Session
    // finished» стрелял для уже закрытого таба (аудит #70 C14).
    if (terminal) this.idleTracker.dispose()

    if (terminal) {
      disposeBackgroundShells(this.tabId)
      this.todos = this.todos.nextSession()
    }
    this.mcp.detached(terminal)
    // Счётчик попыток здесь НЕ сбрасывается: connect() при живом сокете
    // зовёт disconnect(), и сброс превращал backoff в вечный 1-секундный
    // цикл при «CLI умирает сразу после спавна». Сброс делают stability-
    // таймер звена (armStability) и явный пользовательский disconnect
    // (endSession).
    if (opts.endSession) this.link.attempt = 0
    this.setState({ status: 'disconnected' })
  }

  /** Final teardown. Only an explicit tab close ends the server CLI. */
  dispose(opts: { endSession?: boolean } = {}): void {
    if (this.disposed) return
    this.disposed = true
    this.desk.returnHeld(CLOSED_WARNING)
    if (this.handoffWait) this.desk.handoff.end([], false)
    this.commands.dispose()
    this.disconnect(opts)
    this.core.handoffWait = undefined
    this.clearJsonlCache()
  }

  /** Returns current connection state. Maps ExtendedConnectionState to
   *  ConnectionState for IPC compatibility. */
  getState(): ConnectionState {
    return toRendererConnectionState(this.state, this.stateAuthority, this.stateAuthorityGeneration,
      this.stateAuthoritySequence, this.stateRevision, this.hooks.failed)
  }

  /** Returns internal extended state (includes 'authenticated'). */
  getExtendedState(): ExtendedConnectionState {
    return { ...this.state }
  }

  /** False when the input could not be handed to an open session socket. */
  sendInput(data: string): boolean {
    return this.trySend({ type: 'session:input', data })
  }
  /** Take refused drafts (all, or these ids) to put back into a composer.
   *  Each is handed out once. */
  claimRestores(ids?: readonly string[]): RefusalRestore[] {
    return this.restores.claim(ids)
  }

  /** A refused draft its chat's input could not take back: kept here whole
   *  until a view claims it (the Put back of the notice). */
  keepRestore(id: string, draft: RefusalRestore['draft']): void {
    this.restores.note(id, { draft, unrestored: [] })
  }

  /** Stop: abort the in-flight upstream stream on the server AND SIGINT the CLI. */
  interruptSession(): void {
    this.send({ type: 'session:interrupt' })
  }

  /** Escape: stop the turn and take back every message no engine has taken
   *  yet. What waits here for the chat to reconnect never reached the server:
   *  it comes back from here; the server returns what it holds itself. */
  escapeSession(): void {
    this.desk.returnHeld(RETURNED_BY_ESCAPE)
    this.send({ type: 'session:interrupt', returnQueue: true })
  }
  /** The user is typing in a chat the server put to sleep: start its CLI. */
  warmSession(): void {
    this.send({ type: 'session:warm' })
  }

  /** Submit a full user message — server wraps it in bracketed paste and
   *  times the Enter via a quiet-window gate. Replaces the renderer's manual
   *  paste+retry dance. */
  submitText(text: string, submissionId?: string, original?: unknown): boolean {
    // No message waits for, or is refused by, component publication (main's
    // contract for every engine). Expansion uses the server's current snapshot;
    // a slash message only refreshes it in the background for later commands.
    if (/^\s*\//.test(text)) this.refreshComponentsInBackground()
    return this.desk.submit(text, submissionId, original)
  }

  private refreshComponentsInBackground(): void {
    const config = this.config
    void refreshComponents(config.serverUrl, config.token, config.cwd).catch((error) =>
      console.warn(`[sync] Background component publication failed: ${error instanceof Error ? error.message : String(error)}`),
    )
  }

  submissionAction(id: string, action: SubmissionAction, dialogEpoch?: string): void {
    this.desk.action(id, action, this.state.status === 'authenticated', dialogEpoch)
  }

  resize(cols: number, rows: number): void {
    this.send({ type: 'session:resize', cols, rows })
  }

  /** `view` has drawn this console up to `mark`; null: it no longer draws it. */
  terminalDrawn(view: unknown, mark: unknown): void {
    if (mark === null) this.drawnRelay.forget(view)
    else this.drawnRelay.drawn(view, mark)
  }

  respondPermission(requestId: string, decision: PermissionDecision): void {
    this.pendingPermissions.get(requestId)?.(decision)
  }

  hasPendingPermission(requestId: string): boolean { return this.pendingPermissions.has(requestId) }
  hasPendingElicitation(requestId: string): boolean { return this.elicitations.has(requestId) }

  hasPendingMcp(requestId: string): boolean { return this.pendingMcpCalls.has(requestId) }

  respondMcp(requestId: string, result: unknown): void {
    if (this.mcp.claimRendererReply(requestId)) void this.mcp.deliver({ type: 'mcp:response', requestId, result })
  }

  denyMcp(requestId: string, reason: string): void {
    if (this.mcp.claimRendererReply(requestId)) void this.mcp.deliver({ type: 'mcp:denied', requestId, reason })
  }

  private reportMcpDeliveryFailure(): void {
    void showOwnedNotice(
      tabConditionOwner(this.tabId, 'mcp-delivery'),
      'warning',
      'Bridge did not acknowledge a tool result. Delivery stopped; the session may still be waiting. Check the session and tool outcome before continuing.',
    )
  }

  private executor?: McpTaskExecutor
  private get taskExecutor(): McpTaskExecutor {
    return (this.executor ??= new McpTaskExecutor(mcpExecutorJournal()))
  }

  private queueMcpResult(outcome: McpOutcome): Promise<McpOutcome> {
    return this.mcp.queue(outcome)
  }
  async replayFromMirror(
    maxRecords = MIRROR_PAINT_RECORDS,
    to?: (channel: string, ...args: unknown[]) => void,
  ): Promise<number> { return this.history.replayFromMirror(maxRecords, to) }
  memoryReaches(copyEnd: number): boolean { return this.history.memoryReaches(copyEnd) }
  emptyBeforeFirstTurn(streams: number): boolean { return this.history.emptyBeforeFirstTurn(streams) }
  getChatEntries(maxRecords = 200): any[] { return this.history.getChatEntries(maxRecords) }
  getViewSnapshot(maxRecords = 200): {
    entries: any[]
    streams: ReturnType<LiveStreamCache['snapshot']>
    status: any
    subagents: { agentName: string; agentId: string; entries: any[] }[]
    boundaries: { boundaries: { ts: string }[]; counts: number[] } | null
  } { return this.history.getViewSnapshot(maxRecords) }
  replayJsonlToRenderer(opts: { mirrorPainted?: boolean; to?: (channel: string, ...args: unknown[]) => void } = {}): void { return this.history.replayJsonlToRenderer(opts) }
  private stopImageProgress(): void { return this.history.stopImageProgress() }
  private clearJsonlCache(): void { return this.history.clearJsonlCache() }
  toolUsageEntries(toolName: string, max = 60): unknown[] { return this.history.toolUsageEntries(toolName, max) }
  resendUsage(to?: (channel: string, ...args: unknown[]) => void): void { return this.history.resendUsage(to) }

  /** Answer a question this session asked ('unknown' otherwise); an answer the
   *  socket cannot carry now keeps it open and offers its card again. */
  respondElicitation(
    requestId: string,
    action: 'accept' | 'deny' | 'dismiss',
    content?: Record<string, unknown>,
  ): 'answered' | 'unknown' | 'undelivered' {
    return this.elicitations.respond(requestId, action, content)
  }
  get unsentEffort(): TabEngine['unsentEffort'] { return this.tabEngine.unsentEffort }
  set unsentEffort(value: TabEngine['unsentEffort']) { this.tabEngine.unsentEffort = value }
  changeEffort(effort: string): boolean { return this.tabEngine.changeEffort(effort) }
  changeModel(model: string, picked?: AgentEngine, shownTurn?: unknown): void { return this.tabEngine.changeModel(model, picked, shownTurn) }
  get unsentPick(): TabEngine['unsentPick'] { return this.tabEngine.unsentPick }
  set unsentPick(value: TabEngine['unsentPick']) { this.tabEngine.unsentPick = value }
  updateBasePrompt(): void { return this.tabEngine.updateBasePrompt() }
  get switchUndo(): TabEngine['switchUndo'] { return this.tabEngine.switchUndo }
  set switchUndo(value: TabEngine['switchUndo']) { this.tabEngine.switchUndo = value }
  settleEngineSwitch(ok: boolean): void { return this.tabEngine.settleEngineSwitch(ok) }
  getEngine(): AgentEngine { return this.tabEngine.getEngine() }

  /** The registered engines as the server last described them (agent:preferences). */
  static engines: readonly AgentEngineInfo[] = KNOWN_ENGINES
  hasConsole(): boolean { return this.tabEngine.hasConsole() }
  private engineModes(): AgentEngineInfo['modes'] { return this.tabEngine.engineModes() }
  requestCodexModels(): void { return this.tabEngine.requestCodexModels() }
  requestEngineModels(engine: AgentEngine, preferences = false, hold = false): boolean { return this.tabEngine.requestEngineModels(engine, preferences, hold) }
  get heldModelLists(): TabEngine['heldModelLists'] { return this.tabEngine.heldModelLists }
  set heldModelLists(value: TabEngine['heldModelLists']) { this.tabEngine.heldModelLists = value }
  setDefaultEngine(engine: AgentEngine): void { return this.tabEngine.setDefaultEngine(engine) }
  noteSessionEngine(engine: AgentEngine | undefined, model: string | undefined): void { return this.tabEngine.noteSessionEngine(engine, model) }

  /** Resume a previous session by conversationId. */
  resume(conversationId: string): void {
    const basePrompt = ConnectionManager.getBasePrompt?.(this.config.cwd) ?? ''
    const host = this.sessionHost ??= ConnectionManager.hostTools?.current
    const { token, cwd } = this.config
    this.link.send(sessionStartFrame({ token, cwd, conversationId, fields: {
      ...(this.config.engine ? { engine: this.config.engine } : {}),
      ...(this.prepareHookSnapshot ? this.hooks.fields() : {}),
      ...(basePrompt ? { basePrompt } : {}),
      ...(host ? { host } : {}),
    } }))
  }
  private ensureMirror(): void { return this.history.ensureMirror() }
  async getMirrorCursor(): Promise<HistoryCursor | null> { return this.history.getMirrorCursor() }
  async readMirrorTail(maxRecords: number): Promise<unknown[]> { return this.history.readMirrorTail(maxRecords) }
  async loadOlderPage(beforePos: number, count: number, range?: HistoryRange): Promise<void> { return this.history.loadOlderPage(beforePos, count, range) }
  loadBoundaries(): void { return this.history.loadBoundaries() }
  loadSegment(fromTs: string, toTs: string): void { return this.history.loadSegment(fromTs, toTs) }
  get selectedSubagent(): ChatHistoryStore['selectedSubagent'] { return this.history.selectedSubagent }
  set selectedSubagent(value: ChatHistoryStore['selectedSubagent']) { this.history.selectedSubagent = value }
  selectSubagent(agentId: string | null): void { return this.history.selectSubagent(agentId) }
  requestJsonlDownload(target: string, agentId?: string): Promise<DownloadResult> { return this.history.requestJsonlDownload(target, agentId) }

  // ─── Private ────────────────────────────────────────────

  commandAction(action: 'list' | 'stop' | 'output' | 'clear', id = ''): void {
    this.commands.action(action, id, this.state.sessionId ?? '', (frame) => this.send(frame as ClientMessage))
  }

  private dispatchMessage(msg: ServerMessage): void {
    if (this.disposed) return
    const helpInfo = (id = this.engine ?? LEGACY_ENGINE) =>
      ConnectionManager.engines.find((info) => info.id === id) ?? KNOWN_ENGINES.find((info) => info.id === id) ?? undescribedEngine(id)
    const skills = () => ipcMain.invokeHandler('skills:list', { sender: this.window.webContents }, this.tabId) as Promise<never>
    if (this.helpSnapshots.intercept(msg, helpInfo, skills, (card) => this.dispatchMessage({ ...msg, ...card } as ServerMessage))) return
    // Handoff, receipts and a resume the server could not find are the core's.
    const own = this.core.receive(msg)
    if (!own) return
    msg = own
    if (msg.type === 'session:output' && this.state.status !== 'authenticated') return
    if (msg.type === 'session:activity' || msg.type === 'streaming:entry' || msg.type === 'streaming:delta' || msg.type === 'streaming:status' ||
        msg.type === 'session:model-changed' || msg.type === 'session:codex-collaboration' ||
        msg.type === 'session:claude-permissions' || (msg.type === 'codex:auth' && msg.sessionId !== undefined)) {
      if (!this.frameIdentity.accept(msg, this.state)) return
    }
    if (this.identityHold && msg.type !== 'session:created' && msg.type !== 'session:error') return
    // History stamped with an identity the tab has not adopted waits for it.
    const history = msg.type === 'jsonl:entries' || msg.type === 'jsonl:status' || msg.type === 'jsonl:subagent-entries'
    if (history && this.core.holdsHistory(msg)) return

    if (this.hooks.receive(msg as Parameters<ConfigHandshake<WebSocket>['receive']>[0])) return
    if (msg.type === 'session:created' || msg.type === 'session:started') this.sessionEndProtocol = msg.sessionEndProtocol === 1
    if (msg.type === 'session:created' || msg.type === 'session:restarted' || msg.type === 'session:started') {
      this.hibernating = false
      this.mcpTaskOwner = msg.mcpTaskOwner
    }
    if (msg.type === 'session:activity' && msg.hibernation) this.hibernating = msg.hibernation !== 'awake'
    if (msg.type === 'commands:request') { this.reportCommands(true); return }
    if (this.commands.receiveFrame(msg, this.state.sessionId) || this.mcp.receive(msg)) return
    handleServerMessage(msg, createHandlerCtx(this.ctxHost(msg)))
    if (msg.type === 'session:conversation-id') this.core.releaseHistory((frame) => this.dispatchMessage(frame))
  }

  private ctxHost(msg: ServerMessage): HandlerCtxHost {
    return {
      port: {
        send: (value) => this.trySend(value),
        sessionId: () => this.state.sessionId,
        engine: () => this.getEngine(),
        window: () => this.window,
        tabId: () => this.tabId,
        publishState: () => this.publishState(),
      },
      permissions: this.permissions,
      engine: this.tabEngine,
      history: this.history,
      frame: msg,
      core: {
        setState: (s) => this.setState(s),
        terminateSessionWithError: (error, awaitClosed) => this.terminateSessionWithError(error, awaitClosed),
        holdRefusal: (error) => {
          this.core.heldRefusal = error
        },
        rejectConfiguration: (error) => {
          this.link.clearEstablish()
          // Refused because this machine's own snapshot upload failed (the
          // server was restarting, the network dropped): a transient cause on
          // our side, not the user's configuration. Reconnecting uploads the
          // snapshot again and starts with the result, as Retry does, so a
          // sleeping chat does not stay on "Sending" until someone clicks it.
          if (this.hooks.failed) {
            this.link.scheduleReconnect()
            return
          }
          this.link.cancelReconnect()
          this.setState({
            ...this.state,
            status: 'error',
            error,
            nextRetryAt: undefined,
            retryAttempt: undefined,
          })
        },
        adoptConversationId: (id, revision, sessionId) => this.adoptConversationId(id, revision, sessionId),
        scheduleReconnect: () => this.link.scheduleReconnect(),
        resetReconnectAttempt: () => {
          this.link.armStability()
        },
        identityCreated: () => {
          this.identity.created()
        },
        noteSessionExit: () => {
          this.noteSessionExit()
        },
        noteIdentityConfirmed: () => {
          this.noteIdentityConfirmed()
        },
        isIntentionallyDisconnected: () => this.link.intentional,
        notifyAuthenticated: (historyStarted) => {
          // Only the session that asked a question can take its answer: a new
          // one (a replaced server, an ended session) withdraws the old cards.
          // A reattach keeps them; the server offers its open ones again.
          if (!this.core.sameSession()) this.elicitations.withdrawAll()
          this.core.reattached(historyStarted)
          ConnectionManager.onAuthenticated?.(this)
        },
      },
      events: {
        activity: this.activity,
        markConsoleFrame: (total) =>
          typeof total === 'number' && Number.isSafeInteger(total) && total >= 0 ? this.drawnRelay.sent(total) : undefined,
        setSettingsDir: (d) => {
          this.settingsDir = d
        },
        isRendererMuted: () => this.rendererMuted,
        notifyElicitationRequest: (p) => this.elicitations.asked(p),
        settleElicitation: (requestId) => this.elicitations.settle(requestId),
        notifySessionTitle: (t) => ConnectionManager.onSessionTitle?.(this.tabId, t),
        notifyConversationId: (id, continues) => ConnectionManager.onConversationId?.(this.tabId, id, continues),
        settleDeletion: (id, ok, error) => this.deletion.settle(id, ok, error),
        notifyAgentPreferences: (engine) => ConnectionManager.onAgentPreferences?.(this.tabId, engine),
        noteEngines: (engines) => {
          if (engines.length) ConnectionManager.engines = engines
        },
        notifyTreeUpdate: (tree) => {
          ConnectionManager.lastTree = tree
          this.window.webContents.send('tree-update', ConnectionManager.currentTree())
        },
        trackActivityForIdle: (rawTitle, isWorking, hookDriven) =>
          this.idleTracker.track(rawTitle, isWorking, hookDriven),
        noteReplayCompleteForIdle: () => this.idleTracker.noteReplayComplete(),
        notifyActivity: (working, hookDriven) => {
          ConnectionManager.onActivity?.(this.tabId, working, hookDriven)
        },
        handleMcpCall: (m) => {
          if (m.toolName !== 'ListWorkspaceSkills') return void runMcpCall(this.mcpCallCtx(), m)
          const config = this.config
          const conversation = this.conversationId
          const session = this.mcpSessionId
          void runMcpCall(this.mcpCallCtx(), m, async () => {
            // An initial conversation id may arrive during publication.
            const changed = () => this.disposed || this.config !== config || this.mcpSessionId !== session ||
              (conversation !== null && this.conversationId !== conversation)
            if (changed()) throw new Error('Conversation changed before publishing components')
            // Freshness is best effort: a failed publication lists the current snapshot.
            await refreshComponents(config.serverUrl, config.token, config.cwd)
              .catch((error) => console.warn('[sync] Component publication failed before listing skills', String(error)))
            if (changed()) throw new Error('Conversation changed while publishing components')
          })
        },
        handleHookExecute: (m) => {
          void runHookExecute(this.mcpCallCtx(), m)
        },
      },
    }
  }

  private mcpCallCtx(): McpCallCtx {
    return {
      workingDirectory: () => tabWorkingDirectory(this.config.cwd),
      commandOwner: () => this.mcpTaskOwner,
      commandsChanged: () => this.commandReporter.changed(),
      todos: this.todos,
      availableTools: this.sessionHost?.tools,
      window: this.window,
      tabId: this.tabId,
      send: (m) => this.send(m),
      reportDeliveryFailure: () => this.reportMcpDeliveryFailure(),
      deliverResult: (outcome) => this.queueMcpResult(outcome),
      registerCancellation: (owner, id, cancel) => this.taskExecutor.attachCancellation(owner, id, cancel),
      pendingMcpCalls: this.pendingMcpCalls,
      pendingPermissions: this.pendingPermissions,
      permissionMode: () => this.permissionMode,
      permissionManager: this.permissionManager,
      denyMcp: (requestId, reason) => void this.mcp.deliver({ type: 'mcp:denied', requestId, reason }),
    }
  }

  /** Send a message to the server via WebSocket. Only sends if the
   *  connection is open. */
  private send(msg: ClientMessage): void {
    this.trySend(msg)
  }

  /** Whether the message was handed to an open socket of this session. */
  private trySend(msg: ClientMessage): boolean {
    return this.core.send(msg)
  }

  /** Deletes a conversation's server data and waits for the server's outcome; unknown, never success, without one. */
  deleteConversationData(conversationId: string, timeoutMs = DELETION_TIMEOUT_MS): Promise<DeletionResult> {
    return this.deletion.delete(conversationId, timeoutMs)
  }

  /** Send a raw JSON message (for server commands like session:delete-data) */
  sendRaw(msg: Record<string, unknown>): void {
    this.core.sendRaw(msg as { type: string })
  }

  /** Update internal state and notify renderer via IPC. */
  private setState(state: ExtendedConnectionState): void {
    state = nextState(this.state, state, this.identityHold !== null, this.link.intentional)
    if (state.status !== 'authenticated' || state.sessionId !== this.state.sessionId) this.stopImageProgress()
    this.state = state
    this.stateRevision++
    if (state.status === 'authenticated') {
      this.link.confirmed()
      if (state.sessionId) {
        this.mcp.confirmed(state.sessionId)
        this.reportCommands()
      }
    } else {
      this.commands.reset()
      this.mcp.lost()
    }
    this.publishState()
  }

  /** `session:error` is a fatal lifecycle/protocol failure. Close our socket as
   * a safeguard even when connected to an older server that only sent the
   * frame but forgot to close; the normal close path schedules reattach. */
  private terminateSessionWithError(error: string, awaitClosed = false): void {
    this.setState({ ...this.state, status: 'error', error })
    // The server stops the CLI after this error and still relays its SessionEnd
    // here; it ends with session:closed. Only a server that announced the
    // protocol promises that message; any other keeps the immediate close.
    if (awaitClosed && this.sessionEndProtocol && this.ws?.readyState === WebSocket.OPEN) {
      const ctx = this.mcpCallCtx()
      waitForSessionClosed(this.link.release()!, (msg, send) => runHookExecute({ ...ctx, send }, msg), () => {},
        () => this.link.scheduleReconnect())
      return
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      this.ws.close(1011, 'Session error')
      return
    }
    this.link.scheduleReconnect()
  }
}
