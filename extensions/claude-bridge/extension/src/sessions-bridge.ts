// Bind native sessions to Bridge conversations; mirror the active chat's title and settings.
import * as kaminide from 'kaminide'
import type { KaminSession } from 'kaminide'
import type * as vscode from 'vscode'
import { ipcMain } from '@kaminide/host-compat'
import type { SessionMenuResult } from '@kamin/bridge-contracts/session-menu'
import { choiceUpdate, openSessionRecord } from '@kamin/bridge-client/host'
import { getDisplayedTab, onDisplayedTabChange } from '@kamin/bridge-host/displayed-tab'
import type { NativeDrafts } from '@kamin/bridge-host/main/ipc/drafts'
import { setSessionActivateHandler } from '@kamin/bridge-host/session-activation'
import { isAgentEngine } from '@kamin/bridge-host/shared/types'
import { agentForNewChat, bridgeMetaFor, readBridgeMeta, type AgentChoice, type BridgeMeta } from './agent-session'
import type { BridgeHost } from './bridge-host'
import { ChatAdoption } from './chat-adoption'
import { deleteNativeSession } from './delete-native-session'
import { DisplayGap } from './display-gap'
import { sessionDraftChats } from './native-draft-chats'
import { NativeRespawnState } from './native-respawn-state'
import { nativeSessionRecord } from './native-session-record'
import { SessionIndicators } from './session-indicators'
import { sessionMenu } from './session-menu'
import { SessionPairs } from './session-pairs'
import { ViewResync } from './view-resync'
import { WarmPool } from './warm-pool'

/** The keys of `T` that hold one listener. */
type ListenerKey<T> = { [K in keyof T]-?: NonNullable<T[K]> extends (...args: never[]) => void ? K : never }[keyof T]

export class SessionsBridge {
  private readonly pairs = new SessionPairs()
  private readonly indicators = new SessionIndicators(this.pairs.sessions)
  private readonly lastChoice = new Map<string, string>()
  /** Native sessions whose chat tab was closed. Only the user opening the
   *  session again brings the tab back; the warm pool and a config change do not. */
  private readonly closedSessions = new Set<string>()
  private readonly warm: WarmPool
  private readonly adoption: ChatAdoption
  private readonly resync: ViewResync
  private recovery: NativeRespawnState | undefined
  private disposed = false
  private readonly subs: kaminide.Disposable[] = []

  constructor(
    private readonly host: BridgeHost,
    private readonly openChat: () => void,
    private readonly storageDir?: string,
  ) {
    const bind = (sessionId: string, tabId: string) => this.bind(sessionId, tabId)
    this.warm = new WarmPool(host, this.pairs, this.closedSessions, bind)
    this.adoption = new ChatAdoption(host, this.pairs, bind, (tabId) => this.forgetTab(tabId))
    this.resync = new ViewResync(host)
    this.subs.push(this.indicators, this.warm, this.adoption, this.resync)
  }

  /** Listens beside whoever holds the one place for a listener. */
  private follow<T, K extends ListenerKey<T>>(source: T, key: K, handler: NonNullable<T[K]>): void {
    type Call = (...args: unknown[]) => void
    const previous = source[key]
    const both = ((...args) => {
      ;(previous as Call | null | undefined)?.(...args)
      ;(handler as Call)(...args)
    }) satisfies Call as T[K]
    source[key] = both
    this.subs.push({
      dispose: () => {
        if (source[key] === both) source[key] = previous
      },
    })
  }

  private onIpc(channel: string, listener: (...args: unknown[]) => void): void {
    ipcMain.on(channel, listener)
    this.subs.push({ dispose: () => ipcMain.removeListener(channel, listener) })
  }

  install(): void {
    this.followTabs()
    this.followSessions()
    // A model from the other agent's group opens a new chat on that agent.
    this.onIpc('agent:new-session', (_event: unknown, engine: unknown, model: unknown) => {
      void this.openAgentChat(engine, model).catch(() => {
        this.pendingChoice = null
      })
    })
    // The gate lives in the chat panel, so an activation before a token is
    // configured does nothing: bind the active session again once there is one.
    this.subs.push({ dispose: this.host.getConfigStore().onDidChange(({ token }) => {
      if (!token) return
      this.onActive(kaminide.sessions.active)
      this.warm.schedule()
    }) })
    // A draft belongs to the chat (its session), which outlives the tab ids.
    this.drafts()?.useChats(sessionDraftChats(this.pairs.sessions, this.host.getTabManager()))
    const respawned = this.storageDir ? this.recover(this.storageDir) : false
    // The active-session event may not fire for the session already active at boot.
    // A restored Bridge selection can differ from the native session sidebar.
    // Only seed from native selection when recovery did not select a live tab.
    // The selected chat must resume its connection after an app restart.
    // Background warm tabs remain dormant until explicitly selected.
    if (!this.host.getTabManager().getActiveTabId()) this.onActive(kaminide.sessions.active, respawned)
    this.recovery?.save()
    // BR-05A: a respawn already restored the user's tab set, warm tabs included.
    // The warm pool is for a cold start; running it again here added up to
    // four more tabs per respawn, including sessions the user closed.
    this.warm.schedule(respawned)
  }

  /** What a tab tells goes onto the session that owns it. */
  private followTabs(): void {
    const tm = this.host.getTabManager()
    const update = (tabId: string, patch: Parameters<typeof kaminide.sessions.updateSession>[1]) => {
      const kid = this.pairs.sessions.get(tabId)
      if (kid) void kaminide.sessions.updateSession(kid, patch)
    }
    this.follow(tm.hooks, 'onConversationId', (tabId, conversationId) => {
      const cwd = tm.getTab(tabId)?.config.cwd ?? null
      const bridge = bridgeMetaFor(conversationId, cwd, tm.getConnection(tabId)?.getEngine())
      // A new conversation is a new record: the key goes with the identity.
      const bridgeChatKey = tm.getTab(tabId)?.chatRecord?.()?.chatKey
      update(tabId, { metadata: { bridge, ...(bridgeChatKey ? { bridgeChatKey } : {}) }, ...(conversationId === null ? { name: 'New conversation' } : {}) })
    })
    this.follow(tm.hooks, 'onWorkspacePermission', (tabId, mode) => {
      const bridgePermissionSelection = tm.getConnection(tabId)?.getPermissionSelection() ?? null
      update(tabId, { metadata: { bridgeWorkspacePermission: mode, bridgePermissionSelection } })
      this.recovery?.save()
    })
    // Keep the latest engine, model and effort even before the first message.
    this.follow(tm.hooks, 'onSessionInfo', (tabId) => this.rememberChoice(tabId))
    this.follow(tm.hooks, 'onSessionTitle', (tabId, title) => {
      if (title) update(tabId, { name: title })
    })
    this.follow(tm.hooks, 'onStatus', (id, status) => this.indicators.status(id, status))
    this.follow(tm.hooks, 'onActivity', (id, working, hooks) => this.indicators.activity(id, working, hooks))
    this.follow(tm.hooks, 'onAsking', (id, asks) => this.indicators.asking(id, asks))
    // One owner of membership: whoever closes a tab (strip, API, native session), its
    // native mapping goes with it, so nothing resolves to a dead tab id or resurrects it.
    this.follow(tm, 'onTabClosing', (tab) => this.noteTabClosed(tab.id))
    // Whoever opens a tab here binds it right away; any other tab is adopted.
    this.follow(tm, 'onTabCreated', (tab) => this.adoption.offer(tab.id))
  }

  /** What the user does in the strip goes onto the tabs. */
  private followSessions(): void {
    // Activate the owning KaminIDE session for a tab. Two callers: the
    // "session finished" toast's Open action, and a switch made in the
    // webview's own tab strip — which otherwise moved the Bridge tab while the
    // host's session list and titlebar stayed highlighting the session the user
    // had just left.
    this.subs.push(setSessionActivateHandler((tabId) => {
      const kid = this.pairs.sessions.get(tabId)
      if (kid) kaminide.sessions.setActiveSession(kid)
    }))
    // Publish whether the chat has caught up with the active session, so host
    // surfaces can show a switch in progress instead of silently claiming the
    // new session while the old transcript is still on screen. Fires from both
    // ends of the gap: the switch that opens it, and the report that closes it.
    this.subs.push({ dispose: onDisplayedTabChange(() => this.publishDisplayGap()) })
    this.subs.push(
      kaminide.sessions.onDidChangeActiveSession((s) => {
        this.onActive(s, true)
        if (s) this.displayGap.activated(s.id)
        this.publishDisplayGap()
      }),
    )
    // Free the Bridge tab when its owning KaminIDE session is deactivated
    // ("Disconnect — free from memory") or deleted. Without this the tab's
    // WebSocket to the server + the server-side CLI stay fully alive until the
    // reaper's idle timeout, so "free from memory" wouldn't actually free
    // anything. onDidChangeActiveSession never reports this — the deactivated
    // session simply stops being active — so we watch the full list.
    this.subs.push(kaminide.sessions.onDidChangeSessions((e) => this.onSessionsChanged(e)))
  }

  /** The tabs of a replaced extension host, and what its frames name. True when there were any. */
  private recover(storageDir: string): boolean {
    const tm = this.host.getTabManager()
    const { sessions, tabs } = this.pairs
    const recovery = new NativeRespawnState(
      storageDir,
      tm,
      () => this.host.getConfigStore().get(),
      sessions,
      tabs,
      () => kaminide.sessions.active,
    )
    this.recovery = recovery
    // A frame replayed after a restart names a tab of the previous run: it
    // goes to the tab that shows the same KaminIDE session now.
    const previous = recovery.previousTabs()
    this.host.setReplayedTabResolver((tabId) => {
      const native = previous.get(tabId)
      if (tm.getTab(tabId) || !native) return undefined
      return tabs.get(native) ?? null
    })
    const respawned = recovery.restore(kaminide.sessions.all, kaminide.sessions.active)
    this.subs.push({ dispose: tm.onDidChangeTabs(() => recovery.save()) })
    return respawned
  }

  /** Ask the CLI to regenerate this session's title from the chat (old-Bridge
   *  "Auto-rename"). Clears the user's name-sticky flag first so the AI title
   *  the CLI emits next is allowed to land (see host updateSession guard), then
   *  injects `/rename` into the live PTY. No-op if the session has no live tab. */
  private regen(tabId: string, kaminId: string | undefined): void {
    const tab = this.host.getTabManager().getTab(tabId)
    if (!tab || tab.connection.isIdentityHeld()) return
    if (kaminId) void kaminide.sessions.updateSession(kaminId, { metadata: { nameSetByUser: false } })
    this.host.regenerateTitle(tabId)
  }
  /** From the native session context menu (host renderer → command). */
  regenerateTitleByKamin(kaminId: string): void {
    const tabId = this.pairs.tabs.get(kaminId)
    if (tabId) this.regen(tabId, kaminId)
  }
  async runSessionMenu(tabId: unknown, action: unknown): Promise<SessionMenuResult> {
    const id = typeof tabId === 'string' && this.pairs.sessions.get(tabId)
    if (!id || this.pairs.tabs.get(id) !== tabId || kaminide.sessions.active?.id !== id) {
      return { ok: false, error: 'This session is no longer active.' }
    }
    if (action === 'delete') {
      const result = await this.deleteSession(id)
      return result.ok ? { ok: true } : { ok: false, error: result.error }
    }
    return sessionMenu(id, action)
  }

  /** From the chat-panel header button (webview → send channel). */
  regenerateTitleByTab(tabId: string): void {
    this.regen(tabId, this.pairs.sessions.get(tabId))
  }

  /** The revealed views that missed session frames while hidden. */
  resyncActive(views: readonly vscode.Webview[]): void {
    if (!this.disposed) this.resync.request(views)
  }

  /** Drop the kamin↔tab mapping (+ hook-driven flag) for a tab we just tore
   *  down. Reactivation goes back through `onActive`, which — finding no live
   *  tab — resumes the conversation fresh from the session's stored metadata. */
  private forgetTab(tabId: string, closed = false): void {
    this.pairs.forget(tabId)
    this.indicators.forget(tabId, closed)
    this.lastChoice.delete(tabId)
  }

  deleteSession(id: string): Promise<{ ok: boolean; error?: string }> {
    return deleteNativeSession(this.host, id, this.pairs.tabs.get(id), (tabId) => this.forgetTab(tabId))
  }

  /** React to session list changes: a session turning `open:false` = the user
   *  disconnected it → free its Bridge tab (server PTY + WS); a removed session
   *  = deleted → close its tab entirely. `changed` also fires for our own
   *  metadata writes (status/working/title), which keep `open` truthy, so those
   *  are ignored — we act only on an explicit `open === false`. */
  private onSessionsChanged(e: kaminide.SessionsChangeEvent): void {
    const tm = this.host.getTabManager()
    for (const s of e.removed) {
      const tabId = this.pairs.tabs.get(s.id)
      if (tabId && tm.getTab(tabId)) {
        tm.closeTab(tabId)
        this.forgetTab(tabId)
      }
      this.closedSessions.delete(s.id)
    }
    if (e.removed.length) this.drafts()?.prune()
    for (const s of e.changed) {
      if (s.open !== false) continue // only the deactivate transition frees the tab
      const tabId = this.pairs.tabs.get(s.id)
      // closeTab, not disconnectTab: forgetTab drops the mapping, so a mere
      // disconnect left a zombie tab (with its full jsonl cache in memory)
      // that nothing could ever reach again — and reactivation spawned a
      // SECOND tab for the same session (audit #70 C6). closeTab persists
      // the session to "inactive" first (onTabClosing), so nothing is lost.
      if (tabId && tm.getTab(tabId)) {
        tm.closeTab(tabId)
        this.forgetTab(tabId)
      }
    }
  }

  /** Mark the ACTIVE session as showing-or-not (display-gap.ts). Only it can be in the gap:
   *  a stale flag left on an off-screen session would be a spinner nothing clears. */
  private publishDisplayGap(): void {
    // Without a token no session gets a tab: the page shows the setup form for all of them.
    const unset = !this.host.getConfigStore().get().token && kaminide.sessions.active
    if (unset) return this.displayGap.changed(unset.id, true)
    const activeTab = this.host.getTabManager().getActiveTabId()
    const kid = activeTab && this.pairs.sessions.get(activeTab)
    if (kid) this.displayGap.changed(kid, getDisplayedTab() === activeTab)
  }

  private readonly displayGap = new DisplayGap((kid, showing) => {
    void kaminide.sessions.updateSession(kid, { metadata: { bridgeShowing: showing } })
  })

  /** A tab closed (by anyone): drop its mapping and keep its session closed. */
  noteTabClosed(tabId: string): void {
    const kid = this.pairs.sessions.get(tabId)
    if (kid !== undefined) this.closedSessions.add(kid)
    this.forgetTab(tabId, true)
  }

  private bind(kaminId: string, tabId: string): void {
    this.pairs.bind(kaminId, tabId)
    this.recovery?.save()
    this.drafts()?.bound(tabId)
    this.rememberRecord(kaminId, tabId)
    this.rememberChoice(tabId)
  }

  /** Keep the chat's record key on its session as soon as the two are paired, before
   *  anything is written there: a chat without a conversation has no other name. */
  private rememberRecord(kid: string, tabId: string): void {
    const bridgeChatKey = this.host.getTabManager().getTab(tabId)?.chatRecord?.()?.chatKey
    if (!bridgeChatKey || kaminide.sessions.all.find((s) => s.id === kid)?.metadata?.bridgeChatKey === bridgeChatKey) return
    void kaminide.sessions.updateSession(kid, { metadata: { bridgeChatKey } })
  }

  /** Keep the chat's model and effort on its session when they change. */
  private rememberChoice(tabId: string): void {
    const kid = this.pairs.sessions.get(tabId)
    const choice = choiceUpdate(kid, this.host.getTabManager().getTab(tabId), this.lastChoice.get(tabId))
    if (!kid || !choice) return
    this.lastChoice.set(tabId, choice.key)
    // Keep draft choices separate from the server's conversation binding.
    void kaminide.sessions.updateSession(kid, {
      metadata: { bridgeEngine: choice.engine ?? null, bridgeModel: choice.model ?? null, bridgeEffort: choice.effort ?? null },
    })
  }

  private drafts(): NativeDrafts | undefined {
    return (this.host as Partial<Pick<BridgeHost, 'getDrafts'>>).getDrafts?.()
  }

  private onActive(s: KaminSession | undefined, userOpened = false): void {
    if (s && !this.adoption.deferSelection(() => this.show(s, userOpened))) this.show(s, userOpened)
  }

  private show(s: KaminSession, userOpened: boolean): void {
    const tm = this.host.getTabManager()
    if (userOpened) this.closedSessions.delete(s.id)
    if (!this.closedSessions.has(s.id)) {
      const existing = this.pairs.tabs.get(s.id)
      if (existing && tm.getTab(existing)) {
        if (userOpened) tm.attachDormant(existing, true)
        tm.switchTab(existing)
      } else this.open(s, userOpened)
    }
    this.openChat()
  }

  /** A tab for a session that has none: its conversation, or a new one. */
  private open(s: KaminSession, userOpened: boolean): void {
    const cfg = this.host.getConfigStore().get()
    if (!cfg.token) return
    const tm = this.host.getTabManager()
    const record = { ...nativeSessionRecord(s), ...this.newChatChoice(s) }
    const tabId = openSessionRecord(tm, { serverUrl: cfg.serverUrl, token: cfg.token }, record, { toRead: userOpened })
    // Legacy rows can share a conversation. A deduplicated resume returns
    // its existing tab without switching to it.
    const reused = this.pairs.sessions.has(tabId)
    if (reused) this.forgetTab(tabId, true)
    this.bind(s.id, tabId)
    if (!reused) return
    if (userOpened) tm.attachDormant(tabId, true)
    tm.switchTab(tabId)
  }

  /** The agent of a session without a conversation; nothing for one that has it. */
  private newChatChoice(s: KaminSession): Partial<AgentChoice> {
    const meta = readBridgeMeta(s.metadata)
    if (meta?.conversationId) return {}
    const draft = isAgentEngine(s.metadata?.bridgeEngine) ? { engine: s.metadata.bridgeEngine } : meta
    const choice = agentForNewChat(draft, this.pendingChoice, this.host.getConfigStore().getDefaultEngine())
    if (!draft?.engine) this.pendingChoice = null
    return choice
  }

  /** "Open a GPT chat" (or back to Claude) from the model selector: a new
   *  KaminIDE session in the active project whose chat starts on that engine.
   *  The choice is also held in memory because the host may activate the new
   *  session before its metadata is written. */
  private pendingChoice: AgentChoice | null = null

  async openAgentChat(engine: unknown, model: unknown): Promise<void> {
    // Any engine the server's registry describes, not a list fixed in this build.
    if (!isAgentEngine(engine) || !this.host.getTabManager().hooks.engines.some((info) => info.id === engine)) return
    const choice: AgentChoice = { engine, ...(typeof model === 'string' && model ? { model } : {}) }
    this.pendingChoice = choice
    const projectId = kaminide.sessions.active?.projectId
    const session = await kaminide.sessions.createSession(projectId ? { projectId } : {})
    const meta: BridgeMeta = { conversationId: null, cwd: null, ...choice }
    await kaminide.sessions.updateSession(session.id, { metadata: { bridge: meta } })
    kaminide.sessions.setActiveSession(session.id)
    this.pendingChoice = null
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const d of this.subs.splice(0).reverse()) d.dispose()
  }
}
