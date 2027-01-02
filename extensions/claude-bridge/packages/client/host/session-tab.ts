// SessionTab: one chat tab on a Bridge server, as a host runs it (KaminIDE's
// extension and the browser workspace host). This is its public side; the
// session itself is TabSession. What only the host can do (local tools,
// shells, hooks, notices, storage paths) comes through SessionTabPorts; the
// view is any `(channel, tabId, payload)` sink.
import type { ClientMessage } from '@kamin/bridge-contracts/mcp-protocol'
import type {
  AgentEngine,
  ConnectionConfig,
  ConnectionState,
  ElicitationRequest,
  PermissionDecision,
  WorkspacePermissionMode,
} from '@kamin/bridge-contracts/types'
import { RETURNED_BY_ESCAPE, type SubmissionAction } from '../session/desk.js'
import type { HistoryCursor } from '../session/history.js'
import type { SentRecord } from '../session/sent-record.js'
import type { TabEngine } from '../session/tab-engine.js'
import type { PermissionSelection, TabPermissions } from '../session/tab-permissions.js'
import type { ViewSnapshot } from './chat-history-replay.js'
import type { HistoryRange } from './chat-history-store.js'
import type { LeftCards } from './left-cards.js'
import { DELETION_TIMEOUT_MS, type DeletionResult } from './deletion.js'
import type { RefusalRestore } from './refusal-restores.js'
import type { SessionTabPorts, TabSocket, TabView } from './session-tab-ports.js'
import type { ExtendedConnectionState } from './tab-connection.js'
import { disposeTab, type DisconnectOptions } from './tab-end.js'
import { TabHooks } from './tab-hooks.js'
import { TabSession } from './tab-session.js'
import type { DownloadResult } from './transcript-download.js'

export type { ExtendedConnectionState } from './tab-connection.js'
export type PermissionMode = WorkspacePermissionMode

export class SessionTab<S extends TabSocket = TabSocket> {
  private readonly session: TabSession<S>

  constructor(
    config: ConnectionConfig,
    window: TabView,
    tabId: string,
    ports: SessionTabPorts<S>,
    conversationId?: string,
    restoredPermission?: unknown,
    restoredSelection?: unknown,
    readonly tabHooks: TabHooks<SessionTab<S>> = new TabHooks(),
  ) {
    this.session = new TabSession(config, window, tabId, ports, tabHooks,
      { conversationId, permission: restoredPermission, selection: restoredSelection },
      () => this.tabHooks.onAuthenticated?.(this))
  }

  getTabId(): string { return this.session.tabId }
  getSessionId(): string | undefined { return this.session.connection.state.sessionId }
  /** An attached chat can already confirm receipts while its hooks are still uploading. */
  receiptSession(): string | undefined {
    return this.session.connection.authenticated && this.session.core.link.open ? this.getSessionId() : undefined
  }
  canSubmit(): boolean { return !!this.receiptSession() && !this.session.start.hooks.pending }
  getSettingsDir(): string | null { return this.session.settingsDir }
  /** The CLI conversation id, also the name of the transcript on the server. */
  getConversationId(): string | null { return this.session.identity.conversationId }

  /** True while the server runs a fresh conversation the tab has not adopted. */
  isIdentityHeld(): boolean { return this.session.identity.hold !== null }

  // ── Connection ──────────────────────────────────────────

  /** Uploads this machine's hooks for a session start; unset: nothing to upload. */
  get prepareHookSnapshot() { return this.session.start.upload }
  set prepareHookSnapshot(upload: import('../session/config-handshake.js').PrepareSnapshot | undefined) { this.session.start.upload = upload }

  /** The next start only shows the chat (startAsleep); the user's act or a started session ends it. */
  get openToRead(): boolean { return this.session.start.toRead }
  set openToRead(value: boolean) { this.session.start.toRead = value }

  /**
   * Initiate WebSocket connection to server. On open, sends session:create
   * with auth token (or session:resume when we have a previous conversationId).
   */
  connect(): void { this.session.core.connect() }

  /** Manual reconnect: a live session first hands off its queued messages. */
  reconnect(): void { this.openToRead = false; this.session.core.reconnect() }

  /** End the session for good, handing its queue to the next one first. */
  disconnectForRebind(): void { this.session.core.disconnectForRebind() }

  disconnect(opts: DisconnectOptions = {}): void { this.session.disconnect(opts) }

  /** Final teardown. Only a tab the person closes, alone or with the app, ends the server CLI. */
  dispose(opts: Pick<DisconnectOptions, 'endSession' | 'leaving'> = {}): void {
    disposeTab(this.session, opts)
  }

  /** The connection state as the views get it. */
  getState(): ConnectionState { return this.session.connection.shown() }

  /** The tab's own state (includes 'authenticated'). */
  getExtendedState(): ExtendedConnectionState { return { ...this.session.connection.state } }

  /** Explicit user choice: bind this tab to a new conversation. */
  chooseNewConversation(): void { this.session.core.chooseNewConversation() }

  /** Explicit user choice: resume the stored conversation again. */
  retryStoredConversation(): void { this.session.core.retryStoredConversation() }

  /** Resume a previous session by conversationId. */
  resume(conversationId: string): void { this.session.start.resume(conversationId) }

  /** Send a raw JSON message (for server commands like session:delete-data) */
  sendRaw(msg: ClientMessage): void { this.session.core.sendRaw(msg) }

  /** Deletes a conversation's server data and waits for the server's outcome; unknown, never success, without one. */
  deleteConversationData(conversationId: string, timeoutMs = DELETION_TIMEOUT_MS): Promise<DeletionResult> {
    return this.session.deletion.delete(conversationId, timeoutMs)
  }

  // ── What the person sends ───────────────────────────────

  /** False when no session took the input: before the server accepts one, it would end the start. */
  sendInput(data: string): boolean { this.session.idle.typed(data); return this.session.connection.authenticated && this.session.send({ type: 'session:input', data }) }

  /** Submit a full user message — server wraps it in bracketed paste and
   *  times the Enter via a quiet-window gate. */
  submitText(text: string, submissionId?: string, original?: unknown, journaled = false): boolean {
    return this.session.submitText(text, submissionId, original, journaled)
  }

  submissionAction(id: string, action: SubmissionAction, dialogEpoch?: string): void {
    this.session.core.desk.action(id, action, this.session.connection.authenticated, dialogEpoch)
  }

  /** Take refused drafts (all, or these ids) to put back into a composer.
   *  Each is handed out once. */
  claimRestores(ids?: readonly string[]): RefusalRestore[] { return this.session.restores.claim(ids) }

  /** A refused draft its chat's input could not take back: kept here whole
   *  until a view claims it (the Put back of the notice). */
  keepRestore(id: string, draft: RefusalRestore['draft']): void { this.session.restores.note(id, { draft, unrestored: [] }) }

  /** Stop: abort the in-flight upstream stream on the server AND SIGINT the CLI. */
  interruptSession(): void { this.stopTurn() }
  /** The person has read that a Stop was lost. */
  dismissStop(): void { this.session.activity.stop.forget() }

  /** Escape: stop the turn and take back every message no engine has taken
   *  yet. What waits here for the chat to reconnect never reached the server:
   *  it comes back from here; the server returns what it holds itself. */
  escapeSession(): void {
    this.session.core.desk.returnHeld(RETURNED_BY_ESCAPE)
    this.stopTurn({ returnQueue: true })
  }

  private stopTurn(more: { returnQueue?: true } = {}): void {
    this.session.idle.stopped()
    this.session.activity.stop.press(stopId => this.session.send({ type: 'session:interrupt', stopId, ...more }))
  }

  /** The user is typing in a chat the server put to sleep: start its CLI. */
  warmSession(): void {
    this.openToRead = false
    this.session.send({ type: 'session:warm' })
  }

  // ── Tool calls, questions and commands ──────────────────

  respondPermission(requestId: string, decision: PermissionDecision): void {
    this.session.tools.mcp.permissions.get(requestId)?.(decision)
  }
  hasPendingPermission(requestId: string): boolean { return this.session.tools.mcp.permissions.has(requestId) }
  hasPendingMcp(requestId: string): boolean { return this.session.tools.mcp.calls.has(requestId) }
  respondMcp(requestId: string, result: unknown): void { this.session.tools.respond(requestId, result) }
  denyMcp(requestId: string, reason: string): void { this.session.tools.deny(requestId, reason) }

  hasPendingElicitation(requestId: string): boolean { return this.session.elicitations.has(requestId) }
  settleSavedPlan(id: string): void { this.session.elicitations.settle(id) }
  /** Shows again the card of a plan that was open when the chat's last tab closed. */
  reopenPlan(card: ElicitationRequest): void { this.session.elicitations.reopen(card) }
  get leftCards(): LeftCards { return this.session.left }
  /** Answer a question this session asked ('unknown' otherwise); an answer the
   *  socket cannot carry now keeps it open and offers its card again. */
  respondElicitation(
    requestId: string,
    action: 'accept' | 'deny' | 'dismiss',
    content?: Record<string, unknown>,
  ): 'answered' | 'unknown' {
    return this.session.elicitations.respond(requestId, action, content)
  }

  commandAction(action: 'list' | 'stop' | 'output' | 'clear', id = ''): void {
    const { session } = this
    session.commands.action(action, id, this.getSessionId() ?? '', (frame) => session.send(frame))
  }

  // ── Views and console ───────────────────────────────────

  get console() { return this.session.console }
  /** No view draws this tab now, or one does again. */
  setRendererMuted(muted: boolean): void { this.session.setMuted(muted) }
  resize(cols: number, rows: number): void { this.session.send({ type: 'session:resize', cols, rows }) }
  terminalDrawn(view: unknown, mark: unknown): void { this.session.console.drawn(view, mark) }

  // ── Permissions ─────────────────────────────────────────

  get claudePermissions(): TabPermissions['claudePermissions'] { return this.session.permissions.claudePermissions }
  set claudePermissions(value: TabPermissions['claudePermissions']) { this.session.permissions.claudePermissions = value }
  get codexCollaboration(): TabPermissions['codexCollaboration'] { return this.session.permissions.codexCollaboration }
  set codexCollaboration(value: TabPermissions['codexCollaboration']) { this.session.permissions.codexCollaboration = value }
  changeClaudePermissionMode(mode: string, sessionId: string): void { this.session.permissions.changeClaudePermissionMode(mode, sessionId) }
  changeCodexCollaboration(mode: string, sessionId: string): void { this.session.permissions.changeCodexCollaboration(mode, sessionId) }
  getWorkspacePermission(): PermissionMode { return this.session.permissions.getWorkspacePermission() }
  setPermissionMode(value: string): boolean { return this.session.permissions.setPermissionMode(value) }
  selectPermissionMode(value: string, workspaceOnly = false): boolean { return this.session.permissions.selectPermissionMode(value, workspaceOnly) }
  permissionPending(): boolean { return this.session.permissions.permissionPending() }
  getPermissionSelection(): PermissionSelection | undefined { return this.session.permissions.getPermissionSelection() }
  finishPlanMode(nativeExit = false): void { this.session.permissions.finishPlanMode(nativeExit) }

  // ── Engine and model ────────────────────────────────────

  get lastEffort(): TabEngine['lastEffort'] { return this.session.engine.lastEffort }
  set lastEffort(value: TabEngine['lastEffort']) { this.session.engine.lastEffort = value }
  getLastModel(): string | null { return this.session.engine.getLastModel() }
  getEngine(): AgentEngine { return this.session.engine.getEngine() }
  goesTo(): ReturnType<TabEngine['goesTo']> { return this.session.engine.goesTo() }
  hasConsole(): boolean { return this.session.engine.hasConsole() }
  /** Not while the server does not answer either: nobody can tell whether the keys would arrive. */
  consoleTakesText(): boolean { return !this.session.connection.state.transportFailure && this.session.engine.consoleTakesText() }
  changeEffort(effort: string): boolean { return this.session.engine.changeEffort(effort) }
  changeModel(model: string, picked?: AgentEngine, shownTurn?: unknown): void { this.session.engine.changeModel(model, picked, shownTurn) }
  updateBasePrompt(): void { this.session.engine.updateBasePrompt() }
  requestCodexModels(): void { this.session.engine.requestCodexModels() }
  requestEngineModels(engine: AgentEngine, preferences = false, hold = false): boolean { return this.session.engine.requestEngineModels(engine, preferences, hold) }
  setDefaultEngine(engine: AgentEngine): void { this.session.engine.setDefaultEngine(engine) }

  // ── History ─────────────────────────────────────────────

  async replayFromMirror(maxRecords?: number, to?: (channel: string, ...args: unknown[]) => void): Promise<number> {
    const first = this.session.stored.first()
    if (first) await first
    return this.session.history.replayFromMirror(maxRecords, to)
  }
  get wasShown(): boolean { return this.session.wasShown }
  /** A turn is under way, or was cut a moment ago. */
  get turnOpen(): boolean { return this.session.turn.open }
  replayJsonlToRenderer(opts: { opening?: boolean; mirrorPainted?: boolean; to?: (channel: string, ...args: unknown[]) => void } = {}): void { this.session.history.replayJsonlToRenderer(opts) }
  getChatEntries(maxRecords = 200): SentRecord[] { return this.session.history.getChatEntries(maxRecords) }
  rowsComing(): boolean { return this.session.history.batcher.holdsMainRows }
  getViewSnapshot(maxRecords = 200): ViewSnapshot { return this.session.history.getViewSnapshot(maxRecords) }
  toolUsageEntries(toolName: string, max = 60): unknown[] { return this.session.history.toolUsageEntries(toolName, max) }
  toolUsageHistory(toolName: string, max = 60): Promise<unknown[]> { return this.session.history.toolUsageHistory(toolName, max) }
  resendUsage(to?: (channel: string, ...args: unknown[]) => void): void { this.session.history.resendUsage(to) }
  getMirrorCursor(): Promise<HistoryCursor | null> { return this.session.history.getMirrorCursor() }
  readMessagesSince(since: number): Promise<unknown[]> { return this.session.history.readMessagesSince(since) }
  loadOlderPage(beforePos: number, count: number, range?: HistoryRange): Promise<void> { return this.session.history.loadOlderPage(beforePos, count, range) }
  loadBoundaries(): void { this.session.history.loadBoundaries() }
  loadSegment(fromTs: string, toTs: string): void { this.session.history.loadSegment(fromTs, toTs) }
  selectSubagent(agentId: string | null): void { this.session.history.selectSubagent(agentId) }
  requestJsonlDownload(target: string, agentId?: string): Promise<DownloadResult> { return this.session.history.requestJsonlDownload(target, agentId) }
}
