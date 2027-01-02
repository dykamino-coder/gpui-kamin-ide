import { randomUUID } from 'crypto'
import type { BrowserWindow } from '@kaminide/host-compat'
import { TabHooks, closeSessionEndTransports, type Leaving, type TabCreation } from '@kamin/bridge-client/host'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { sessionSettings } from '@kamin/bridge-contracts/session-settings'
import type { ConnectionConfig, TabInfo } from '../shared/types'
import { closeOwnedNotices, tabNoticeOwner } from './notifications/owned-notices'
import { matchesResume } from './resume-identity'
import { connectAfterSync, wakeTab } from './tabs/attach'
import { Disconnected } from './tabs/disconnected'
import { newTab, type ResumeConfig } from './tabs/new-tab'
import { OpenTabs } from './tabs/open-tabs'
import type { Tab } from './tabs/tab'
import { TabActs } from './tabs/tab-acts'
import { TabQuestions } from './tabs/tab-questions'
import type { ConnectionManager } from './ws/kaminide-tab'

/** Opens, shows and closes the tabs of this host. */
export class TabManager {
  /** What this host's tabs report and receive (tab-hooks.ts); every tab gets this object. */
  readonly hooks = new TabHooks<ConnectionManager>()
  private readonly open: OpenTabs
  /** What the user does in a chat. */
  readonly acts: TabActs
  /** Answers to what a session asked. */
  readonly questions: TabQuestions

  /** Invoked for every tab created with a cwd. */
  onProjectOpened: ((cwd: string) => void) | null = null
  /** Invoked when a tab with a cwd is closed and no other tab references that cwd. */
  onProjectClosed: ((cwd: string) => void) | null = null
  /** Fires before disconnect and deletion for every tab, including sessions
   *  without a conversation ID. Used to clean up tab-owned background work;
   *  callers may also inspect the optional session metadata. */
  onTabClosing: ((tab: Tab) => void) | null = null
  /** Fires once the tab's session has ended, before the views hear that it closed. */
  onTabClosed: ((tab: Tab) => void) | null = null
  /** The server deleted a conversation: nothing kept for it is needed. */
  onConversationDeleted: ((conversationId: string) => void) | null = null
  /** Fires right after a tab is created and registered. Used to start
   *  per-tab background work — plugin monitors, etc. — that needs to die
   *  when the tab closes. */
  onTabCreated: ((tab: Tab) => void) | null = null

  private readonly disconnected: Disconnected

  constructor(window: BrowserWindow, storageDir?: string) {
    this.disconnected = new Disconnected(storageDir)
    this.open = new OpenTabs(window)
    this.acts = new TabActs(this.open)
    this.questions = new TabQuestions(this.open)
    this.hooks.oneStep = (act) => this.open.oneStep(act)
    this.hooks.staysDisconnected = (tabId) => this.open.byId.get(tabId)?.waits === 'manual'
    this.hooks.onNotRunning = (tabId) => {
      const tab = this.open.byId.get(tabId)
      if (tab && tab.waits !== 'manual') tab.waits = 'dormant'
      this.open.tellListChanged()
    }
  }

  /** Create a new tab. In the foreground it becomes the active one and connects. */
  createTab(config: ConnectionConfig, opts: TabCreation = {}): string {
    const tabId = opts.restored?.id ?? opts.id ?? randomUUID()
    // Idempotent by id: a retried create must not open a second tab. An id that
    // names a different live tab is the caller's error, never a silent no-op.
    const existing = this.open.byId.get(tabId)
    if (existing) {
      if ((existing.config.cwd ?? '') !== (config.cwd ?? ''))
        throw new Error(`tab ${tabId} already belongs to another chat`)
      return tabId
    }
    return this.openTab(config, opts, tabId)
  }

  /** Open a tab on an existing conversation. */
  resumeSession(config: ResumeConfig, opts: TabCreation = {}): string {
    const tabId = opts.restored?.id ?? opts.id ?? randomUUID()
    const existing = this.open.byId.get(tabId)
    if (existing) {
      if (!matchesResume(existing, config)) throw new Error(`tab ${tabId} already belongs to another chat`)
      return tabId
    }
    // One tab per conversation: a retried or late resume returns the tab that
    // already holds it instead of attaching a second client to the same chat.
    for (const open of this.open.byId.values()) if (matchesResume(open, config)) return open.id
    return this.openTab(config, opts, tabId, config)
  }

  private openTab(config: ConnectionConfig, opts: TabCreation, tabId: string, resume?: ResumeConfig): string {
    const label = this.open.labelFor(opts.restored?.label)
    const tab = newTab({ window: this.open.window, hooks: this.hooks, label }, config, opts, tabId, resume)
    this.disconnected.restore(tab)
    this.open.byId.set(tabId, tab)
    if (opts.background) tab.connection.setRendererMuted(!this.open.isDrawn(tabId))
    else this.open.show(tab)
    emitPageEvent(this.open.window.webContents, 'tab:created', this.open.info(tab))
    if (!opts.background) this.open.tellSwitched(tabId)
    this.open.tellListChanged()

    // Fire after renderer is notified so the listener can already query
    // anything that depends on the tab being registered.
    try {
      this.onTabCreated?.(tab)
    } catch {
      console.warn('[Bridge] Tab creation listener failed')
    }
    // Register the folder before admission, even for a restored chat still on its local mirror.
    if (config.cwd) this.onProjectOpened?.(config.cwd)
    if (!opts.background && !opts.dormant) connectAfterSync(this.open, tab)
    return tabId
  }

  /** Show a tab; one that was only warmed attaches to its session now. */
  switchTab(tabId: string, request?: string): void {
    const tab = this.open.byId.get(tabId)
    if (!tab) {
      if (request) this.open.tellSwitched(this.open.activeId, request)
      return
    }
    this.open.show(tab)
    if (!tab.waits && tab.connection.getExtendedState().status === 'disconnected') tab.connection.connect()
    this.open.tellSwitched(tabId, request)
  }

  /** A dormant tab attaches to its conversation without a user act (restored
   *  unconfirmed messages need the server's list); a live one is left alone.
   *  `toRead`: the user only opened it, so no engine starts for it. */
  attachDormant(tabId: string, toRead = false): void {
    wakeTab(this.open, tabId, toRead)
  }

  isDormant(tabId: string): boolean {
    return this.open.byId.get(tabId)?.waits === 'dormant'
  }

  /** Disconnect a tab's session without removing the tab: its history stays
   *  visible, and the user can reconnect or close it separately. */
  disconnectTab(tabId: string, reason: 'rebind' | 'delete' = 'rebind'): void {
    const tab = this.open.byId.get(tabId)
    if (!tab) return
    this.disconnected.set(tab, reason !== 'delete')
    // Deletion ends the CLI without negotiating a transfer to another session.
    if (reason === 'delete') tab.connection.disconnect({ endSession: true })
    else tab.connection.disconnectForRebind()
    this.open.tellListChanged()
  }

  /** Connect a disconnected tab again; its stored config resumes the same conversation. */
  reconnectTab(tabId: string): void {
    const tab = this.open.byId.get(tabId)
    if (!tab) return
    this.disconnected.set(tab, false)
    // Explicit reconnect replaces the PTY. Automatic reattachment keeps scrollback.
    emitPageEvent(this.open.window.webContents, 'bridge:console-reset', tabId)
    tab.connection.reconnect()
    this.open.tellListChanged()
  }

  /** Close every open tab. Used when the user swaps tokens — the in-memory
   *  tabs belong to the old token's server-side sessions and can't be reused. */
  closeAllTabs(): void {
    const ids = Array.from(this.open.byId.keys())
    // Bulk close must not lazily connect the next tab on its way to closing it.
    this.open.activeId = null
    for (const id of ids) this.closeTab(id)
    // One sequenced "no active tab" for the whole batch, not one per close.
    if (ids.length > 0) this.open.tellSwitched(null)
  }

  /** Close any tab, active or not. Idempotent: an id this host does not hold
   *  still gets `tab:closed`, so a view that kept a row the host had already
   *  dropped (a child respawn, a lost event) converges instead of keeping it. */
  closeTab(tabId: string, owner: 'workspace' | 'native' = 'workspace'): void {
    const { byId, window } = this.open
    const tab = byId.get(tabId)
    if (!tab) {
      if (typeof tabId === 'string' && tabId) emitPageEvent(window.webContents, 'tab:closed', tabId)
      return
    }
    tab.waits = undefined
    // Tab-owned monitors and language servers can start before the CLI
    // announces a conversation ID. Their cleanup must not depend on identity.
    this.onTabClosing?.(tab)
    // Only a permanent close releases the tab’s local subscriptions and history.
    tab.connection.dispose({ endSession: true })
    this.onTabClosed?.(tab)
    // Every notice this tab owns ends with it (a pending choice settles
    // `undefined`, so nothing acts on the closed tab afterwards).
    closeOwnedNotices(tabNoticeOwner(tabId))
    byId.delete(tabId)
    if (this.open.activeId === tabId) {
      // The native strip chooses once, even when the next session has no tab yet.
      this.open.activeId = owner === 'native' ? null : [...byId.keys()].at(-1) ?? null
      if (this.open.activeId) this.switchTab(this.open.activeId)
      // The last tab closed: every view (webview, browser SDK, workspace)
      // learns it from the same sequenced switch, not by guessing.
      else this.open.tellSwitched(null)
    }
    emitPageEvent(window.webContents, 'tab:closed', tabId)
    this.open.tellListChanged()

    const { cwd } = tab.config
    if (cwd && !this.getDistinctCwds().includes(cwd)) this.onProjectClosed?.(cwd)
  }

  /** Explicit Disconnect publishes an empty list to all attached views. */
  disconnectAll(): void {
    const folders = this.getDistinctCwds()
    this.dispose()
    for (const cwd of folders) this.onProjectClosed?.(cwd)
    this.open.tellListChanged()
  }

  /** Terminal client disposal. The server's CLI sessions end only when the person closed the app (`sessionEnds`). */
  dispose(leaving?: Leaving): void {
    const { byId } = this.open
    for (const [id, tab] of byId) {
      tab.waits = undefined
      closeOwnedNotices(tabNoticeOwner(id))
      tab.connection.dispose({ leaving })
    }
    this.open.reset()
    if (leaving !== 'closed') closeSessionEndTransports()
  }

  get size(): number {
    return this.open.byId.size
  }

  getTab(tabId: string): Tab | undefined {
    return this.open.byId.get(tabId)
  }

  getActiveTabId(): string | null {
    return this.open.activeId
  }

  getConnection(tabId: string): ConnectionManager | undefined {
    return this.open.byId.get(tabId)?.connection
  }

  /** Any connection to send the server a command over, a running one first. */
  getFirstConnection(): ConnectionManager | null {
    const connections = Array.from(this.open.byId.values(), (tab) => tab.connection)
    return connections.find((c) => c.getExtendedState().status === 'authenticated') ?? connections[0] ?? null
  }

  /** Every distinct cwd an open tab references. */
  getDistinctCwds(): string[] {
    return [...new Set([...this.open.byId.values()].flatMap((tab) => tab.config.cwd || []))]
  }

  set nativeSessions(sessions: ReadonlyMap<string, string>) {
    this.open.nativeSessions = sessions
  }

  set nativeNames(names: () => ReadonlyMap<string, string>) {
    this.open.nativeNames = names
  }

  /** What the program calls the chat; undefined where no program draws its tab. */
  nativeName(tabId: string): string | undefined {
    const session = this.open.nativeSessions?.get(tabId)
    return session && this.open.nativeNames?.().get(session)
  }

  listTabs(): TabInfo[] {
    return this.open.list()
  }

  tabListSnapshot(): { revision: number; generation: number; tabs: TabInfo[] } {
    return this.open.snapshot()
  }

  selecting(session: string | undefined, choice: number, show: () => void): void {
    this.open.selecting({ session, choice }, show)
  }

  activeSwitch(): ReturnType<OpenTabs['lastSwitch']> {
    return this.open.lastSwitch()
  }

  onDidChangeTabs(listener: () => void): () => void {
    return this.open.onDidChange(listener)
  }

  notifyTabListChanged(): void {
    this.open.tellListChanged()
  }

  updateTabSessionInfo(tabId: string, effort?: string | null, model?: string | null): void {
    const tab = this.open.byId.get(tabId)
    if (!tab) return
    Object.assign(tab, sessionSettings(tab, { engine: tab.connection.getEngine(), effort, model }))
    tab.settingsDir = tab.connection.getSettingsDir() || tab.settingsDir
    this.open.tellListChanged()
  }

  /** The topic the CLI gave the conversation. */
  updateTabSessionTitle(tabId: string, title: string): void {
    const tab = this.open.byId.get(tabId)
    if (!tab) return
    tab.sessionTitle = title
    this.open.tellListChanged()
  }
}
