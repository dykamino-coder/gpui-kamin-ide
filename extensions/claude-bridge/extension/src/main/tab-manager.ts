import path from 'path'
import fs from 'fs'
import os from 'os'
import { randomUUID } from 'crypto'
import type { BrowserWindow } from '@kaminide/host-compat'
import { ConnectionManager } from './ws/connection-manager'
import { closeSessionEndTransports } from './ws/session-close'
import { closeOwnedNotices, tabNoticeOwner } from './notifications/owned-notices'
import { syncUserData, syncProjectData, resetSyncTimers } from './sync/sync-client'
import { hostGeneration } from './host-generation'
import type { AgentEngine, ConnectionConfig, ConnectionState, TabInfo, PermissionDecision } from '../shared/types'

const _tabLogPath = path.join(os.tmpdir(), 'ocb-tab-debug.log')
function tabLog(msg: string) {
  try {
    fs.appendFileSync(_tabLogPath, `[${new Date().toISOString()}] ${msg}\n`)
  } catch {}
}

export interface Tab {
  id: string
  config: ConnectionConfig
  connection: ConnectionManager
  label: string // "#1", "#2", etc.
  folderName: string // basename(cwd) for sidebar grouping
  createdAt: string // ISO timestamp
  effort?: string // current effort level
  model?: string // current model
  sessionTitle?: string // auto-generated topic from CLI ("Fix auth bug")
  conversationId?: string // CLI conversation UUID (for resume)
  settingsDir?: string // server-side settings directory path
}

/** Trusted host restoration metadata; never accepted directly from renderer IPC. */
interface TabCreationOptions {
  background?: boolean
  workspacePermission?: unknown
  permissionSelection?: unknown
  restored?: Pick<Tab, 'id' | 'label' | 'createdAt' | 'effort'>
  /** Caller-minted tab id: the caller knows the id before the host replies, so
   *  a reply that is lost or late can never leave it targeting another tab. */
  id?: string
  /** Restored tab: shows its local history but attaches no CLI until the user
   *  acts in it (types, sends, reconnects). Switching to it is not an act. */
  dormant?: boolean
}

export class TabManager {
  private tabs = new Map<string, Tab>()
  // Foreground startup owns the initial connect until user/project sync settles.
  private pendingConnect = new Set<string>()
  // Restored tabs that must not attach to a server session until the user acts.
  private dormant = new Set<string>()
  private activeTabId: string | null = null
  // Monotonic switch sequence. Every `tab:switched` carries the seq at which it
  // was emitted; the webview keeps the highest it has seen and rejects any lower
  // one. This is the whole fix for the overtake bug — activeTabId was pure
  // last-write-wins across a fork-IPC boundary, so a late switch to a session
  // the user had already left could win and render the wrong conversation
  // ("went back to A, the iframe finished loading B"). Assigned here because the
  // extension consumes host activeChange events in order, so seq order == intent
  // order regardless of how the IPC frames race downstream.
  private switchSeq = 0
  private readonly generation = hostGeneration()
  private readonly stateListeners = new Set<() => void>()
  onDidChangeTabs(listener: () => void): () => void {
    this.stateListeners.add(listener)
    return () => {
      this.stateListeners.delete(listener)
    }
  }
  private publishState(): void {
    for (const listener of this.stateListeners) listener()
  }
  /** Emit `tab:switched` with the next sequence number. The single choke point
   *  for every switch so none can slip out unsequenced. */
  /** The last switch every view has been told, to repeat it to a view that
   *  missed it (same sequence number: nothing switches again). */
  activeSwitch(): { tabId: string | null; seq: number; generation: number } {
    return { tabId: this.activeTabId, seq: this.switchSeq, generation: this.generation }
  }

  private emitSwitched(tabId: string | null): void {
    this.window.webContents.send('tab:switched', tabId, ++this.switchSeq, this.generation)
    this.publishState()
  }
  private window: BrowserWindow

  // The highest "#n" label given or restored. Labels count across folders: the
  // native session strip lists every open chat, and per-folder numbers showed
  // two "#1".
  private labelCounter = 0

  /** A label no open tab has: the restored one while free, else the next "#n". */
  private labelFor(restored?: string): string {
    const taken = new Set([...this.tabs.values()].map((tab) => tab.label))
    const numbered = restored?.match(/^#(\d+)$/)
    if (numbered) this.labelCounter = Math.max(this.labelCounter, Number(numbered[1]))
    if (restored && !taken.has(restored)) return restored
    let label: string
    do label = `#${++this.labelCounter}`
    while (taken.has(label))
    return label
  }

  /** Invoked when a tab's cwd becomes active (tab created with cwd). */
  onProjectOpened: ((cwd: string) => void) | null = null
  /** Invoked when a tab with a cwd is closed and no other tab references that cwd. */
  onProjectClosed: ((cwd: string) => void) | null = null
  /** Fires before disconnect and deletion for every tab, including sessions
   *  without a conversation ID. Used to clean up tab-owned background work;
   *  callers may also inspect the optional session metadata. */
  onTabClosing: ((tab: Tab) => void) | null = null
  /** Fires right after a tab is created and registered. Used to start
   *  per-tab background work — plugin monitors, etc. — that needs to die
   *  when the tab closes. */
  onTabCreated: ((tab: Tab) => void) | null = null

  constructor(window: BrowserWindow) {
    this.window = window
  }

  /** Snapshot of every distinct cwd currently referenced by an open tab. */
  getDistinctCwds(): string[] {
    const set = new Set<string>()
    for (const tab of this.tabs.values()) {
      if (tab.config.cwd) set.add(tab.config.cwd)
    }
    return [...set]
  }

  /**
   * Create a new tab with its own ConnectionManager.
   * Automatically connects and becomes the active tab.
   */
  createTab(config: ConnectionConfig, opts: TabCreationOptions = {}): string {
    const tabId = opts.restored?.id ?? opts.id ?? randomUUID()
    // Idempotent by id: a retried create must not open a second tab. An id that
    // names a different live tab is the caller's error, never a silent no-op.
    const existing = this.tabs.get(tabId)
    if (existing) {
      if ((existing.config.cwd ?? '') !== (config.cwd ?? ''))
        throw new Error(`tab ${tabId} already belongs to another chat`)
      return tabId
    }
    const folderName = config.cwd ? path.basename(config.cwd) : 'default'
    tabLog(
      `createTab: tabId=${tabId.slice(0, 8)} folder=${folderName} cwd=${config.cwd || 'none'} total=${this.tabs.size + 1} stack=${new Error().stack
        ?.split('\n')
        .slice(1, 4)
        .map((l) => l.trim())
        .join(' | ')}`,
    )

    const label = this.labelFor(opts.restored?.label)

    const connection = new ConnectionManager(
      config,
      this.window,
      tabId,
      undefined,
      opts.workspacePermission,
      opts.permissionSelection,
    )

    connection.prepareHookSnapshot = () => this.triggerSync(config, false)
    const tab: Tab = {
      id: tabId,
      config,
      connection,
      label,
      folderName,
      createdAt: opts.restored?.createdAt ?? new Date().toISOString(),
      model: config.model,
      effort: opts.restored?.effort ?? config.effort,
    }

    this.tabs.set(tabId, tab)
    if (opts.dormant) this.dormant.add(tabId)
    if (!opts.background && !opts.dormant) this.pendingConnect.add(tabId)
    if (!opts.background) this.activeTabId = tabId

    // Notify renderer
    this.window.webContents.send('tab:created', this.getTabInfo(tab))
    if (!opts.background) this.emitSwitched(tabId)
    this.notifyTabListChanged()

    // Fire after renderer is notified so the listener can already query
    // anything that depends on the tab being registered.
    try {
      this.onTabCreated?.(tab)
    } catch (err) {
      tabLog(`onTabCreated threw: ${err}`)
    }

    // Emit project-opened only when this cwd becomes newly referenced.
    if (config.cwd) {
      const otherRefs = [...this.tabs.values()].filter((t) => t.id !== tabId && t.config.cwd === config.cwd).length
      if (otherRefs === 0) this.onProjectOpened?.(config.cwd)
    }

    // Sync user & project data to bridge before connecting (fire-and-forget).
    // Guard: the sync takes seconds — if the tab was closed meanwhile (user
    // closed it, or a token swap ran closeAllTabs), connect() would spawn an
    // orphan CLI session for a ghost tab that nothing ever closes until the
    // server's 30-min idle reaper.
    if (opts.background) connection.setRendererMuted(true)
    if (opts.background || opts.dormant) return tabId
    this.connectAfterSync(tab)

    return tabId
  }

  /**
   * Disconnect a tab's WebSocket session without removing the tab.
   * Keeps chat history visible; user can reconnect or close separately.
   */
  disconnectTab(tabId: string): void {
    const tab = this.tabs.get(tabId)
    if (!tab) return
    this.pendingConnect.delete(tabId)
    // Explicit user action — end the server session now (a bare socket close
    // would only detach it for the reattach grace window).
    tab.connection.disconnectForRebind()
  }

  /**
   * Re-open a disconnected tab's WebSocket session (ConnectionManager.connect
   * tears down any stale socket first). Reuses the tab's stored config so the
   * server resumes the same conversation.
   */
  reconnectTab(tabId: string): void {
    const tab = this.tabs.get(tabId)
    if (!tab) return
    this.pendingConnect.delete(tabId)
    this.dormant.delete(tabId)
    // The prior disconnectTab ended the server session (endSession), so this
    // connect() resumes a BRAND-NEW PTY. Tell every webview to wipe the dead
    // session's console screen — the terminal lives in the Console tool's iframe
    // (a different JS context from the Reconnect button), so this must be a
    // broadcast, not an in-webview call. Only the MANUAL reconnect path fires
    // this; auto-reconnect (ConnectionManager.scheduleReconnect → connect) does
    // NOT, so a transient blip that reattaches the live PTY keeps its scrollback.
    this.window.webContents.send('bridge:console-reset', tabId)
    tab.connection.reconnect()
  }

  /**
   * Close a tab and disconnect its session.
   */
  /** Close every open tab. Used when the user swaps tokens — the in-memory
   *  tabs belong to the old token's server-side sessions and can't be reused. */
  closeAllTabs(): void {
    const ids = Array.from(this.tabs.keys())
    // Bulk close must not lazily connect the next tab on its way to closing it.
    this.activeTabId = null
    for (const id of ids) this.closeTab(id)
    // One sequenced "no active tab" for the whole batch, not one per close.
    if (ids.length > 0) this.emitSwitched(null)
  }

  /** Close any tab, active or not. Idempotent: an id this host does not hold
   *  still gets `tab:closed`, so a view that kept a row the host had already
   *  dropped (a child respawn, a lost event) converges instead of keeping it. */
  closeTab(tabId: string): void {
    const tab = this.tabs.get(tabId)
    if (!tab) {
      if (typeof tabId === 'string' && tabId) this.window.webContents.send('tab:closed', tabId)
      return
    }
    this.pendingConnect.delete(tabId)
    this.dormant.delete(tabId)

    // Tab-owned monitors and language servers can start before the CLI
    // announces a conversation ID. Their cleanup must not depend on identity.
    this.onTabClosing?.(tab)

    // Explicit close — end the server session (see disconnectTab).
    tab.connection.disconnect({ endSession: true })
    // Every notice this tab owns ends with it (a pending choice settles
    // `undefined`, so nothing acts on the closed tab afterwards).
    closeOwnedNotices(tabNoticeOwner(tabId))
    const closedCwd = tab.config.cwd
    this.tabs.delete(tabId)

    // If we closed the active tab, switch to another or null
    if (this.activeTabId === tabId) {
      const remaining = Array.from(this.tabs.keys())
      this.activeTabId = remaining.length > 0 ? remaining[remaining.length - 1] : null
      if (this.activeTabId) {
        this.switchTab(this.activeTabId)
      } else {
        // The last tab closed: every view (webview, browser SDK, workspace)
        // learns it from the same sequenced switch, not by guessing.
        this.emitSwitched(null)
      }
    }

    this.window.webContents.send('tab:closed', tabId)
    this.notifyTabListChanged()

    // Emit project-closed only when no other tab still references this cwd.
    if (closedCwd) {
      const stillOpen = [...this.tabs.values()].some((t) => t.config.cwd === closedCwd)
      if (!stillOpen) this.onProjectClosed?.(closedCwd)
    }
  }

  /**
   * Switch the active tab (for the renderer to display).
   */
  switchTab(tabId: string): void {
    const tab = this.tabs.get(tabId)
    if (!tab) return
    tabLog(`switchTab: tabId=${tabId.slice(0, 8)} seq=${this.switchSeq + 1}`)
    // Only the shown tab forwards its live transcript; the one left behind is
    // muted again (its activity and questions still arrive on their own
    // channels). First reveal of a warm-pool tab: the webview finds its store
    // empty and pulls the cached transcript itself; a return catches up.
    const previous = this.activeTabId
    if (previous && previous !== tabId) this.tabs.get(previous)?.connection.setRendererMuted(true)
    tab.connection.setRendererMuted(false)
    // Lazy attach: warm-pool tabs are created WITHOUT a server connection (see
    // resumeSession background) — the first switch binds to the live CLI.
    if (
      !this.pendingConnect.has(tabId) &&
      !this.dormant.has(tabId) &&
      tab.connection.getExtendedState().status === 'disconnected'
    ) {
      tab.connection.connect()
    }
    this.activeTabId = tabId
    this.emitSwitched(tabId)
  }

  /**
   * Get info for all tabs.
   */
  listTabs(): TabInfo[] {
    return Array.from(this.tabs.values()).map((tab) => this.getTabInfo(tab))
  }

  /** Numbers every list a view is sent: a view takes the newest one, whether
   *  it came as a change event or as the snapshot it asked for. */
  private listRevision = 0

  /** The whole list with its revision (tab:list-snapshot). */
  tabListSnapshot(): { revision: number; tabs: TabInfo[] } {
    return { revision: this.listRevision, tabs: this.listTabs() }
  }

  /**
   * Find an existing tab with the given cwd (case-insensitive on Windows).
   */
  findTabByCwd(cwd: string): string | null {
    const normalized = cwd.replace(/[\\/]+$/, '').toLowerCase()
    for (const tab of this.tabs.values()) {
      const tabCwd = (tab.config.cwd ?? '').replace(/[\\/]+$/, '').toLowerCase()
      if (tabCwd === normalized) return tab.id
    }
    return null
  }

  /**
   * Get the active tab ID.
   */
  getActiveTabId(): string | null {
    return this.activeTabId
  }

  /**
   * Get the ConnectionManager for a specific tab.
   */
  getConnection(tabId: string): ConnectionManager | undefined {
    return this.tabs.get(tabId)?.connection
  }

  /**
   * Get the active tab's ConnectionManager.
   */
  getActiveConnection(): ConnectionManager | undefined {
    if (!this.activeTabId) return undefined
    return this.tabs.get(this.activeTabId)?.connection
  }

  /**
   * Get connection state for a tab.
   */
  getConnectionState(tabId: string): ConnectionState {
    const tab = this.tabs.get(tabId)
    return (
      tab?.connection.getState() ?? {
        status: 'disconnected',
        authority: 'missing',
        authorityGeneration: 0,
        authoritySequence: 0,
        revision: 0,
      }
    )
  }

  /**
   * Send PTY input to a specific tab.
   */
  interruptSession(tabId: string): void {
    this.tabs.get(tabId)?.connection.interruptSession()
  }

  /** Refused drafts of this tab (all, or these ids), each handed out once. */
  claimRestores(tabId: string, ids?: readonly string[]): ReturnType<ConnectionManager['claimRestores']> {
    return this.tabs.get(tabId)?.connection.claimRestores(ids) ?? []
  }

  keepRestore(tabId: string, id: string, draft: Parameters<ConnectionManager['keepRestore']>[1]): void {
    this.tabs.get(tabId)?.connection.keepRestore(id, draft)
  }

  escapeSession(tabId: string): void {
    this.tabs.get(tabId)?.connection.escapeSession()
  }

  /** The user typed in the chat: a dormant tab attaches now, a live one asks
   *  the server to wake a hibernated CLI. */
  warmSession(tabId: string): void {
    if (this.wake(tabId)) return
    this.tabs.get(tabId)?.connection.warmSession()
  }

  /** False when the tab is gone or its session could not take the input now. */
  sendInput(tabId: string, data: string): boolean {
    this.wake(tabId)
    return this.tabs.get(tabId)?.connection.sendInput(data) ?? false
  }

  /** Submit a user message via the server-side quiet-window Enter gate. */
  submitText(tabId: string, text: string, submissionId?: string, original?: unknown): void {
    this.wake(tabId)
    this.tabs.get(tabId)?.connection.submitText(text, submissionId, original)
  }

  isDormant(tabId: string): boolean {
    return this.dormant.has(tabId)
  }

  /** An engine's model list belongs to the account, not to a chat: a chat
   *  without a socket (dormant) asks over another open chat. With none open,
   *  opening its menu is an act in it: it attaches and asks once it is back. */
  requestEngineModels(tabId: string, engine: AgentEngine, preferences: boolean): void {
    const own = this.tabs.get(tabId)?.connection
    if (!own) return
    if (own.requestEngineModels(engine, preferences)) return
    for (const tab of this.tabs.values())
      if (tab.connection !== own && tab.connection.requestEngineModels(engine, preferences)) return
    own.requestEngineModels(engine, preferences, true)
    this.wake(tabId)
  }

  /** A model or engine pick is a user act too: a dormant tab attaches, and its
   *  connection sends the pick once the session is back. */
  changeModel(tabId: string, model: string, engine?: AgentEngine, shownTurn?: unknown): void {
    const connection = this.tabs.get(tabId)?.connection
    if (!connection) return
    this.wake(tabId)
    connection.changeModel(model, engine, shownTurn)
  }

  /** A dormant tab attaches to its conversation without a user act (restored
   *  unconfirmed messages need the server's list); a live one is left alone. */
  attachDormant(tabId: string): void {
    this.wake(tabId)
  }

  /** First user act in a dormant tab: attach it to its conversation. */
  private wake(tabId: string): boolean {
    const tab = this.tabs.get(tabId)
    if (!tab || !this.dormant.delete(tabId)) return false
    tab.connection.setRendererMuted(false)
    this.pendingConnect.add(tabId)
    this.connectAfterSync(tab)
    this.notifyTabListChanged()
    return true
  }

  submissionAction(
    tabId: string,
    id: string,
    action: 'cancel' | 'push' | 'interrupt' | 'steer' | 'close-dialog' | 'dismiss',
    dialogEpoch?: string,
  ): void {
    this.tabs.get(tabId)?.connection.submissionAction(id, action, dialogEpoch)
  }

  /**
   * Resize terminal for a specific tab.
   */
  resize(tabId: string, cols: number, rows: number): void {
    this.tabs.get(tabId)?.connection.resize(cols, rows)
  }

  /** `view` has drawn the tab's console up to `mark` (null: it stopped drawing it). */
  terminalDrawn(tabId: string, view: unknown, mark: unknown): void {
    this.tabs.get(tabId)?.connection.terminalDrawn(view, mark)
  }

  /** `view` draws no console any more (gone, hidden or refusing delivery). */
  forgetTerminalView(view: unknown): void {
    for (const tab of this.tabs.values()) tab.connection.terminalDrawn(view, null)
  }

  /**
   * Respond to permission request (routed to correct tab's connection).
   */
  respondPermission(requestId: string, decision: PermissionDecision, tabId?: string): void {
    // A card names its tab: request ids of different sessions can repeat.
    if (typeof tabId === 'string') {
      const connection = this.tabs.get(tabId)?.connection
      if (connection?.hasPendingPermission(requestId)) connection.respondPermission(requestId, decision)
      // Answered elsewhere, cancelled, or the tab is gone: settle the card.
      else this.settleQuestion('permission', tabId, requestId)
      return
    }
    // An older client names no tab: the owner is whichever tab holds it.
    for (const tab of this.tabs.values()) {
      tab.connection.respondPermission(requestId, decision)
    }
  }

  private settleQuestion(kind: 'permission' | 'elicitation', tabId: string, requestId: string): void {
    try {
      if (kind === 'permission') this.window.webContents.send('permission-resolved', tabId, { requestId })
      else this.window.webContents.send('elicitation-resolved', tabId, { requestId })
    } catch {
      // A detached view reconciles its cards on the next workspace snapshot.
    }
  }

  /**
   * Respond to MCP tool call — ТОЛЬКО владельцу requestId. Броадкаст во все
   * табы слал mcp:response чужим сессиям (сервер получал ответы на
   * неизвестные requestId) и плодил ложные mcp-activity (аудит #70 C15).
   */
  respondMcp(requestId: string, result: unknown): void {
    for (const tab of this.tabs.values()) {
      if (tab.connection.hasPendingMcp(requestId)) {
        tab.connection.respondMcp(requestId, result)
        return
      }
    }
    console.warn(`[mcp] respondMcp: no tab owns request ${requestId}`)
  }

  /**
   * Deny MCP tool call — ТОЛЬКО владельцу requestId (см. respondMcp).
   */
  denyMcp(requestId: string, reason: string): void {
    for (const tab of this.tabs.values()) {
      if (tab.connection.hasPendingMcp(requestId)) {
        tab.connection.denyMcp(requestId, reason)
        return
      }
    }
    console.warn(`[mcp] denyMcp: no tab owns request ${requestId}`)
  }

  /**
   * Respond to elicitation request (routed to correct tab's connection).
   */
  respondElicitation(
    requestId: string,
    action: 'accept' | 'deny' | 'dismiss',
    content?: Record<string, unknown>,
    tabId?: string,
  ): void {
    if (typeof tabId === 'string') {
      const connection = this.tabs.get(tabId)?.connection
      // An undelivered answer keeps the question; its connection says so to the card.
      if ((connection?.respondElicitation(requestId, action, content) ?? 'unknown') === 'unknown')
        this.settleQuestion('elicitation', tabId, requestId)
      return
    }
    // An older client names no tab: only the tab that holds the request answers.
    for (const tab of this.tabs.values()) {
      if (tab.connection.respondElicitation(requestId, action, content) !== 'unknown') return
    }
  }

  /**
   * Resume a previous session by creating a new tab with resume flag.
   *
   * `background: true` = the warm pool: the tab is created, connected and its
   * transcript cached WITHOUT becoming the active tab (no `tab:switched`, no
   * focus steal) — so a later switch to this session renders instantly instead
   * of paying the cold connect+replay in front of the user. Background resumes
   * also skip the per-tab sync: the foreground session's sync already pushed
   * the user data, and a burst of warm-pool resumes must not become a sync storm.
   */
  resumeSession(
    config: ConnectionConfig & {
      conversationId: string
      sessionLabel?: string
    },
    opts: TabCreationOptions = {},
  ): string {
    const tabId = opts.restored?.id ?? opts.id ?? randomUUID()
    if (this.tabs.has(tabId)) return tabId
    // One tab per conversation: a retried or late resume returns the tab that
    // already holds it instead of attaching a second client to the same chat.
    for (const open of this.tabs.values()) if (open.conversationId === config.conversationId) return open.id
    const folderName = config.cwd ? path.basename(config.cwd) : 'default'
    tabLog(
      `resumeSession: tabId=${tabId.slice(0, 8)} convId=${config.conversationId.slice(0, 8)} folder=${folderName} label=${config.sessionLabel || 'none'} bg=${opts.background ? 1 : 0} total=${this.tabs.size + 1}`,
    )

    const label = this.labelFor(opts.restored?.label)

    const connection = new ConnectionManager(
      config,
      this.window,
      tabId,
      config.conversationId,
      opts.workspacePermission,
      opts.permissionSelection,
    )

    connection.prepareHookSnapshot = () => this.triggerSync(config, false)
    const tab: Tab = {
      id: tabId,
      config,
      connection,
      label,
      folderName,
      createdAt: opts.restored?.createdAt ?? new Date().toISOString(),
      conversationId: config.conversationId,
      sessionTitle: config.sessionLabel,
      model: config.model,
      effort: opts.restored?.effort ?? config.effort,
    }

    this.tabs.set(tabId, tab)
    if (opts.dormant) this.dormant.add(tabId)
    if (!opts.background && !opts.dormant) this.pendingConnect.add(tabId)
    if (!opts.background) this.activeTabId = tabId

    this.window.webContents.send('tab:created', this.getTabInfo(tab))
    if (!opts.background) this.emitSwitched(tabId)
    this.notifyTabListChanged()
    try {
      this.onTabCreated?.(tab)
    } catch (err) {
      tabLog(`onTabCreated threw: ${err}`)
    }

    if (opts.dormant && !opts.background) return tabId
    if (opts.background) {
      // Warm DATA only: no server connection at boot. Connecting the whole
      // pool replayed several histories into the one exthost thread at once
      // and starved the webview's startup invokes for tens of seconds. The
      // transcript paints from the local mirror (prefill / activation-time
      // replay); the WS+CLI attach lazily on first switch — the server keeps
      // the CLI alive anyway, so that attach is a fast rebind, not a respawn.
      connection.setRendererMuted(true)
      return tabId
    }

    // Sync user & project data to bridge before connecting (fire-and-forget).
    // Тот же guard, что в createTab: закрытый за время sync таб не должен
    // порождать orphan-сессию (WS open handler шлёт session:resume сам —
    // conversationId передан конструктору).
    this.connectAfterSync(tab)

    return tabId
  }

  /**
   * Explicit Disconnect / app quit: cancel owned work before forgetting tabs.
   * A browser view detaching must never call this terminal path.
   */
  disconnectAll(): void {
    this.dispose()
  }

  /** Terminal client disposal, without ending the server's CLI sessions. */
  dispose(): void {
    this.pendingConnect.clear()
    this.dormant.clear()
    for (const tab of this.tabs.values()) tab.connection.dispose()
    this.tabs.clear()
    this.activeTabId = null
    // A closed tab may still hold its socket for its SessionEnd hooks.
    closeSessionEndTransports()
  }

  /**
   * Number of open tabs.
   */
  get size(): number {
    return this.tabs.size
  }

  /**
   * Get mapping from server sessionId → tab info.
   * Used to enrich session tree with tab metadata (label, folderName).
   */
  getSessionTabMap(): Map<string, TabInfo> {
    const map = new Map<string, TabInfo>()
    for (const tab of this.tabs.values()) {
      const sessionId = tab.connection.getSessionId()
      if (sessionId) {
        map.set(sessionId, this.getTabInfo(tab))
      }
    }
    return map
  }

  /** Get the first active connection (for sending commands to server) */
  getFirstConnection(): ConnectionManager | null {
    for (const tab of this.tabs.values()) {
      if (tab.connection.getExtendedState().status === 'authenticated') return tab.connection
    }
    // Fallback: any connection
    const first = this.tabs.values().next()
    return first.done ? null : first.value.connection
  }

  // ─── Private ────────────────────────────────────────────

  private connectAfterSync(tab: Tab): void {
    const connectIfAlive = () => {
      if (this.pendingConnect.delete(tab.id) && this.tabs.get(tab.id) === tab) tab.connection.connect()
    }
    const sync = this.triggerSync(tab.config)
    // A reopened chat shows its history at once: its resume says the upload is
    // still running and the CLI starts after it (ConnectionManager.startSession).
    // A new chat's CLI starts with the create, so it waits for the upload.
    if (tab.conversationId) connectIfAlive()
    else sync.then(connectIfAlive, connectIfAlive)
  }

  /**
   * Sync user-level and project-level data to the bridge server.
   * Called before WS connect; debounced internally (60s).
   */
  private async triggerSync(config: ConnectionConfig, fresh = true): Promise<boolean> {
    if (!config.serverUrl || !config.token) return false
    try {
      // Every new chat resets the debounce so skills/agents/commands the user
      // just added in the UI hit the server before the session actually starts.
      if (fresh) resetSyncTimers()
      // Sync user data (skills, agents, CLAUDE.md, settings.json)
      const user = await syncUserData(config.serverUrl, config.token)
      // Sync project data if CWD is set
      if (config.cwd) {
        const project = await syncProjectData(config.serverUrl, config.token, config.cwd)
        return user.ok && project.ok
      }
      return user.ok
    } catch (err) {
      tabLog(`triggerSync error: ${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }

  /**
   * Update effort/model for a tab (called from session-restarted IPC).
   */
  updateTabSessionInfo(tabId: string, effort?: string, model?: string): void {
    const tab = this.tabs.get(tabId)
    if (!tab) return
    if (effort) tab.effort = effort
    if (model) tab.model = model
    // Pick up settingsDir from connection (set during session:created)
    const sd = tab.connection.getSettingsDir()
    if (sd) tab.settingsDir = sd
    this.notifyTabListChanged()
  }

  /**
   * Update session title (auto-generated topic from CLI).
   */
  updateTabSessionTitle(tabId: string, title: string): void {
    const tab = this.tabs.get(tabId)
    if (!tab) return
    tab.sessionTitle = title
    this.notifyTabListChanged()
  }

  getTabSessionTitle(tabId: string): string | undefined {
    return this.tabs.get(tabId)?.sessionTitle
  }

  getTab(tabId: string): Tab | undefined {
    return this.tabs.get(tabId)
  }

  private getTabInfo(tab: Tab): TabInfo {
    // One atomic read: status/sessionId/retry metadata must describe the same
    // connection revision or a list snapshot can manufacture a hybrid state.
    const connection = tab.connection.getState()
    return {
      id: tab.id,
      cwd: tab.config.cwd ?? '',
      label: tab.label,
      folderName: tab.folderName,
      createdAt: tab.createdAt,
      status: connection.status,
      connectionAuthority: connection.authority,
      connectionAuthorityGeneration: connection.authorityGeneration,
      connectionAuthoritySequence: connection.authoritySequence,
      connectionRevision: connection.revision,
      inputBytes: connection.inputBytes,
      error: connection.error,
      resumeNotFound: connection.resumeNotFound,
      nextRetryAt: connection.nextRetryAt,
      retryAttempt: connection.retryAttempt,
      refusal: connection.refusal,
      effort: tab.effort,
      model: tab.model,
      dormant: this.dormant.has(tab.id) || undefined,
      engine: tab.connection.getEngine(),
      workspacePermission: tab.connection.getWorkspacePermission(),
      permissionSelection: tab.connection.getPermissionSelection(),
      permissionPending: tab.connection.permissionPending?.() || undefined,
      claudePermissions: tab.connection.claudePermissions,
      codexCollaboration: tab.connection.codexCollaboration,
      sessionTitle: tab.sessionTitle,
      conversationId: tab.conversationId,
      sessionId: connection.sessionId,
      settingsDir: tab.settingsDir,
    }
  }

  private notifyTabListChanged(): void {
    this.publishState()
    this.listRevision++
    if (this.window.isDestroyed()) return
    this.window.webContents.send('tab:list-changed', this.listTabs(), this.listRevision)
  }

  /** Public version for external callers (e.g. onConversationId, onSessionInfo) */
  notifyTabListChangedPublic(): void {
    this.notifyTabListChanged()
  }
}
