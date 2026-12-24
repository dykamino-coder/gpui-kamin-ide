// Bind native sessions to Bridge conversations; mirror the active chat's title and settings.
import { SessionIndicators } from './session-indicators'
import { DisplayGap } from './display-gap'
import { sessionMenu } from './session-menu'
import type { SessionMenuResult } from '@kamin/bridge-contracts/session-menu'
import * as kaminide from 'kaminide'
import type { KaminSession } from 'kaminide'
import type { BridgeHost } from './bridge-host'
import type * as vscode from 'vscode'
import { ipcMain } from '@kaminide/host-compat'
import { deleteNativeSession } from './delete-native-session'
import { setSessionActivateHandler } from '@kamin/bridge-host/session-activation'
import { getDisplayedTab, onDisplayedTabChange } from '@kamin/bridge-host/displayed-tab'
import { agentForNewChat, bridgeMetaFor, readBridgeMeta, type AgentChoice, type BridgeMeta } from './agent-session'
import { isAgentEngine } from '@kamin/bridge-host/shared/types'
import { NativeRespawnState } from './native-respawn-state'
import { sessionDraftChats } from './native-draft-chats'
import type { NativeDrafts } from '@kamin/bridge-host/main/ipc/drafts'
import { choiceUpdate, openSessionRecord, sessionChoice, type SessionRecord } from '@kamin/bridge-client/host'
import { catchUp, resyncParts } from '@kamin/bridge-host/catch-up'

// Warm pool: how long after install/config the OTHER open sessions are resumed
// in the background, and how many at most. The delay keeps the boot bandwidth
// (active session's connect + MCP discovery + first replay) for the session the
// user is looking at; the cap keeps a large fleet from spawning a CLI each.
const WARM_RESTORE_DELAY_MS = 4000
const WARM_POOL_MAX = 4
// Webview pre-fill: paint each warm tab's transcript into the webview store
// from the LOCAL DISK MIRROR — one session at a time, spaced out — so even the
// FIRST switch renders instantly. No server involved: warm tabs don't connect
// at boot at all (the boot replay storm was the exthost stall), the WS+CLI
// attach lazily on first switch.
const PREFILL_START_MS = 8000
const PREFILL_STAGGER_MS = 3000

export class SessionsBridge {
  private readonly kaminToTab = new Map<string, string>()
  private readonly tabToKamin = new Map<string, string>()
  private readonly indicators = new SessionIndicators(this.tabToKamin)
  private readonly lastChoice = new Map<string, string>()
  private disposed = false
  private readonly subs: kaminide.Disposable[] = []

  private recovery: NativeRespawnState | undefined
  constructor(
    private readonly host: BridgeHost,
    private readonly openChat: () => void,
    private readonly storageDir?: string,
  ) {}

  private listen<T, K extends keyof T>(source: T, key: K, handler: T[K]): void {
    const previous = source[key]
    source[key] = handler
    this.subs.push({ dispose: () => { if (source[key] === handler) source[key] = previous } })
  }

  private onIpc(channel: string, listener: (...args: unknown[]) => void): void {
    ipcMain.on(channel, listener)
    this.subs.push({ dispose: () => ipcMain.removeListener(channel, listener) })
  }

  install(): void {
    // Bind Claude conversationId + AI title back onto the owning KaminIDE session.
    const prevConv = this.host.getTabManager().hooks.onConversationId
    this.listen(this.host.getTabManager().hooks, 'onConversationId', (tabId, conversationId, continues) => {
      prevConv?.(tabId, conversationId, continues)
      const kid = this.tabToKamin.get(tabId)
      if (!kid) return
      const tm = this.host.getTabManager()
      const cwd = tm.getTab(tabId)?.config.cwd ?? null
      const meta = bridgeMetaFor(conversationId, cwd, tm.getConnection(tabId)?.getEngine())
      void kaminide.sessions.updateSession(kid, {
        metadata: { bridge: meta },
        ...(conversationId === null ? { name: 'New conversation' } : {}),
      })
    })
    const prevPermission = this.host.getTabManager().hooks.onWorkspacePermission
    this.listen(this.host.getTabManager().hooks, 'onWorkspacePermission', (tabId, mode) => {
      prevPermission?.(tabId, mode)
      const kid = this.tabToKamin.get(tabId)
      const bridgePermissionSelection = this.host.getTabManager().getConnection(tabId)?.getPermissionSelection() ?? null
      if (kid)
        void kaminide.sessions.updateSession(kid, {
          metadata: { bridgeWorkspacePermission: mode, bridgePermissionSelection },
        })
      this.recovery?.save()
    })
    // Keep the latest engine, model and effort even before the first message.
    const prevInfo = this.host.getTabManager().hooks.onSessionInfo
    this.listen(this.host.getTabManager().hooks, 'onSessionInfo', (tabId, effort, model) => {
      prevInfo?.(tabId, effort, model)
      this.rememberChoice(tabId)
    })
    const prevTitle = this.host.getTabManager().hooks.onSessionTitle
    this.listen(this.host.getTabManager().hooks, 'onSessionTitle', (tabId, title) => {
      prevTitle?.(tabId, title)
      const kid = this.tabToKamin.get(tabId)
      if (kid && title) void kaminide.sessions.updateSession(kid, { name: title })
    })

    this.subs.push(this.indicators)
    this.listen(this.host.getTabManager().hooks, 'onStatus', (id, status) => this.indicators.status(id, status))
    this.listen(this.host.getTabManager().hooks, 'onActivity', (id, working, hooks) => this.indicators.activity(id, working, hooks))

    // Activate the owning KaminIDE session for a tab. Two callers: the
    // "session finished" toast's Open action, and a switch made in the
    // webview's own tab strip — which otherwise moved the Bridge tab while the
    // host's session list and titlebar stayed highlighting the session the user
    // had just left.
    this.subs.push(setSessionActivateHandler((tabId) => {
      const kid = this.tabToKamin.get(tabId)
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
    // WebSocket to the server + the server-side Claude PTY stay fully alive
    // until the reaper's idle timeout (~30min), so "free from memory" wouldn't
    // actually free anything. onDidChangeActiveSession never reports this — the
    // deactivated session simply stops being active — so we watch the full list.
    this.subs.push(kaminide.sessions.onDidChangeSessions((e) => this.onSessionsChanged(e)))
    // The active-session event may not fire for the already-active session at
    // boot — bind it explicitly. Re-bind once a token is configured (the gate
    // lives in the chat panel, so the first activation before config is a no-op).
    // A model from the other agent's group opens a new chat on that agent.
    this.onIpc('agent:new-session', (_event: unknown, engine: unknown, model: unknown) => {
      void this.openAgentChat(engine, model).catch(() => {
        this.pendingChoice = null
      })
    })
    this.onIpc('set-config', () => {
      if (this.host.getConfigStore().get().token) {
        this.onActive(kaminide.sessions.active)
        this.scheduleWarmRestore()
      }
    })
    // One owner of membership: whoever closes a tab (strip, API, native
    // session), its native mapping goes with it, so nothing can resolve to a
    // dead tab id or resurrect it under the old mapping.
    const tm0 = this.host.getTabManager()
    // A draft belongs to the chat (its session), which outlives the tab ids.
    this.drafts()?.useChats(sessionDraftChats(this.tabToKamin, tm0))
    const prevClosing = tm0.onTabClosing
    this.listen(tm0, 'onTabClosing', (tab) => {
      prevClosing?.(tab)
      this.noteTabClosed(tab.id)
    })
    // The session strip is the one list of chats. A chat opened from the chat
    // view itself (createTab, a resumed saved conversation) had no session
    // there: the strip kept highlighting the chat the user had left. Whoever
    // opens a tab here binds it right away; any other tab is adopted.
    const prevCreated = tm0.onTabCreated
    this.listen(tm0, 'onTabCreated', (tab) => {
      prevCreated?.(tab)
      queueMicrotask(() => {
        if (this.disposed || this.tabToKamin.has(tab.id)) return
        this.adoptions = this.adoptions.then(() => this.adoptTab(tab.id)).catch((error) =>
          console.warn('[sessions] Could not give a chat its KaminIDE session', error))
      })
    })
    let respawned = false
    if (this.storageDir) {
      const tm = this.host.getTabManager()
      this.recovery = new NativeRespawnState(
        this.storageDir,
        tm,
        () => this.host.getConfigStore().get(),
        this.tabToKamin,
        this.kaminToTab,
        () => kaminide.sessions.active,
      )
      // A frame replayed after a restart names a tab of the previous run: it
      // goes to the tab that shows the same KaminIDE session now.
      const previous = this.recovery.previousTabs()
      this.host.setReplayedTabResolver((tabId) => {
        const native = previous.get(tabId)
        if (tm.getTab(tabId) || !native) return undefined
        return this.kaminToTab.get(native) ?? null
      })
      respawned = this.recovery.restore(kaminide.sessions.all, kaminide.sessions.active)
      this.subs.push({ dispose: tm.onDidChangeTabs(() => this.recovery?.save()) })
    }
    // A restored Bridge selection can differ from the native session sidebar.
    // Only seed from native selection when recovery did not select a live tab.
    // The selected chat must resume its connection after an app restart.
    // Background warm tabs remain dormant until explicitly selected.
    if (!this.host.getTabManager().getActiveTabId()) this.onActive(kaminide.sessions.active, respawned)
    this.recovery?.save()
    // BR-05A: a respawn already restored the user's tab set, warm tabs included.
    // The warm pool is for a cold start; running it again here added up to
    // WARM_POOL_MAX more tabs per respawn, including sessions the user closed.
    if (!respawned) this.scheduleWarmRestore()
  }

  // ─── Warm pool ────────────────────────────────────────────────────────────
  // Prepare recent conversations from the local mirror. Only selection connects them.
  private warmTimer: ReturnType<typeof setTimeout> | null = null

  private scheduleWarmRestore(): void {
    if (this.warmTimer) return
    this.warmTimer = setTimeout(() => {
      this.warmTimer = null
      try {
        this.warmRestore()
      } catch {
        /* warm pool is an optimisation — never break boot */
      }
    }, WARM_RESTORE_DELAY_MS)
  }

  private warmRestore(): void {
    const cfg = this.host.getConfigStore().get()
    if (!cfg.token) return
    const tm = this.host.getTabManager()
    const activeId = kaminide.sessions.active?.id
    const candidates = kaminide.sessions.all
      .filter((s) => s.open && s.id !== activeId && !this.closedSessions.has(s.id))
      .sort((a, b) => b.lastOpened - a.lastOpened)
    const seen = new Set<string>()
    let warmed = 0
    for (const s of candidates) {
      const id = readBridgeMeta(s.metadata)?.conversationId
      if (!id || seen.has(id)) continue
      seen.add(id)
      const current = this.kaminToTab.get(s.id)
      if (current && tm.getTab(current)) continue
      const tabId = openSessionRecord(tm, { serverUrl: cfg.serverUrl, token: cfg.token }, this.record(s), {
        background: true,
        dormant: true,
      })
      // An alias of a live tab costs neither a slot nor a replay timer.
      if (!tabId || this.tabToKamin.has(tabId)) continue
      this.bind(s.id, tabId)
      const t = setTimeout(
        () => {
          this.prefillTimers.delete(t)
          if (this.kaminToTab.get(s.id) !== tabId) return
          const conn = tm.getConnection(tabId)
          if (!conn) return
          void conn
            .replayFromMirror()
            .then((painted) => {
              conn.replayJsonlToRenderer({ mirrorPainted: painted > 0 })
            })
            .catch(() => {
              conn.replayJsonlToRenderer()
            })
        },
        PREFILL_START_MS + warmed * PREFILL_STAGGER_MS,
      )
      this.prefillTimers.add(t)
      if (++warmed === WARM_POOL_MAX) break
    }
  }

  private readonly prefillTimers = new Set<ReturnType<typeof setTimeout>>()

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
    const tabId = this.kaminToTab.get(kaminId)
    if (tabId) this.regen(tabId, kaminId)
  }
  async runSessionMenu(tabId: unknown, action: unknown): Promise<SessionMenuResult> {
    const id = typeof tabId === 'string' && this.tabToKamin.get(tabId)
    if (!id || this.kaminToTab.get(id) !== tabId || kaminide.sessions.active?.id !== id) {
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
    this.regen(tabId, this.tabToKamin.get(tabId))
  }

  /** Catch up the revealed views that missed session frames while hidden: the
   *  tab list, the active switch and its cached JSONL. Per VS Code a hidden
   *  webview view drops postMessage, so a session switch or live entries behind
   *  a collapsed panel are missed; BridgeHost records that gap per view at the
   *  dropped send. Only those views get the catch-up, and nothing switches:
   *  the last switch is repeated with its own sequence number, so views that
   *  saw it ignore nothing new and no connection is touched. The webview dedups
   *  on `_ord`, so a catch-up never duplicates or reorders entries. */
  resyncActive(views: readonly vscode.Webview[]): void {
    if (this.disposed) return
    for (const view of views) this.resyncViews.add(view)
    // Коалесценция: attach-волна на старте (все aux-вью привязываются подряд,
    // каждый помечен stale) дёргала бы полный реплей на каждый reveal.
    if (this.resyncTimer) return
    this.resyncTimer = setTimeout(() => {
      this.resyncTimer = null
      const targets = [...this.resyncViews]
      this.resyncViews.clear()
      if (!targets.length) return
      // The tab list (initial connection events may precede view attachment),
      // the last switch, its chat's replay and receipts, and what still waits
      // for an answer. The host judges the frames as one resync per view.
      const parts = resyncParts(this.host.getTabManager().activeSwitch().tabId)
      this.host.runResync(targets, send => catchUp(this.host, targets, parts, send))
    }, 300)
  }
  private resyncTimer: ReturnType<typeof setTimeout> | null = null
  private readonly resyncViews = new Set<vscode.Webview>()

  /** Drop the kamin↔tab mapping (+ hook-driven flag) for a tab we just tore
   *  down. Reactivation goes back through `onActive`, which — finding no live
   *  tab — resumes the conversation fresh from the session's stored metadata. */
  private forgetTab(tabId: string, closed = false): void {
    const kid = this.tabToKamin.get(tabId)
    this.tabToKamin.delete(tabId)
    if (kid !== undefined) this.kaminToTab.delete(kid)
    this.indicators.forget(tabId, closed)
    this.lastChoice.delete(tabId)
  }

  deleteSession(id: string): Promise<{ ok: boolean; error?: string }> {
    return deleteNativeSession(this.host, id, this.kaminToTab.get(id), tabId => this.forgetTab(tabId))
  }

  /** React to session list changes: a session turning `open:false` = the user
   *  disconnected it → free its Bridge tab (server PTY + WS); a removed session
   *  = deleted → close its tab entirely. `changed` also fires for our own
   *  metadata writes (status/working/title), which keep `open` truthy, so those
   *  are ignored — we act only on an explicit `open === false`. */
  private onSessionsChanged(e: kaminide.SessionsChangeEvent): void {
    const tm = this.host.getTabManager()
    for (const s of e.removed) {
      const tabId = this.kaminToTab.get(s.id)
      if (tabId && tm.getTab(tabId)) {
        tm.closeTab(tabId)
        this.forgetTab(tabId)
      }
      this.closedSessions.delete(s.id)
    }
    if (e.removed.length) this.drafts()?.prune()
    for (const s of e.changed) {
      if (s.open !== false) continue // only the deactivate transition frees the tab
      const tabId = this.kaminToTab.get(s.id)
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

  private projectFolder(s: KaminSession): string | undefined {
    return kaminide.sessions.projects.find((p) => p.id === s.projectId)?.folderPath ?? undefined
  }

  /** A native session as the chat it reopens (the IDE keeps the open set). */
  private record(s: KaminSession): SessionRecord {
    const meta = readBridgeMeta(s.metadata)
    return {
      // The chat's own folder, as it was opened. The IDE files a chat opened in a
      // folder that is not one of its projects under the open project, and that
      // folder must not become the chat's on restore. An empty one is none.
      cwd: meta?.cwd || this.projectFolder(s),
      ...(meta?.conversationId ? { conversationId: meta.conversationId } : {}),
      title: s.name,
      ...(meta?.engine ? { engine: meta.engine } : {}),
      ...sessionChoice({ model: s.metadata?.bridgeModel, effort: s.metadata?.bridgeEffort }),
      workspacePermission: s.metadata?.bridgeWorkspacePermission,
      permissionSelection: s.metadata?.bridgePermissionSelection,
    }
  }

  /** Mark the ACTIVE session as showing-or-not (display-gap.ts). Only it can be in the gap:
   *  a stale flag left on an off-screen session would be a spinner nothing clears. */
  private publishDisplayGap(): void {
    const tm = this.host.getTabManager()
    const activeTab = tm.getActiveTabId()
    if (!activeTab) return
    const kid = this.tabToKamin.get(activeTab)
    if (!kid) return
    this.displayGap.changed(kid, getDisplayedTab() === activeTab)
  }

  private readonly displayGap = new DisplayGap((kid, showing) => {
    void kaminide.sessions.updateSession(kid, { metadata: { bridgeShowing: showing } })
  })

  /** Native sessions whose chat tab was closed. Only the user opening the
   *  session again brings the tab back; the warm pool and a config change do not. */
  private readonly closedSessions = new Set<string>()

  /** A tab closed (by anyone): drop its mapping and keep its session closed. */
  noteTabClosed(tabId: string): void {
    const kid = this.tabToKamin.get(tabId)
    if (kid !== undefined) this.closedSessions.add(kid)
    this.forgetTab(tabId, true)
  }

  private adoptions: Promise<void> = Promise.resolve()
  /** The chat whose session is being created: the host may activate that
   *  session before createSession returns it. */
  private adopting: string | null = null

  /** Gives a tab no session owns its session in the strip: the one already
   *  showing its conversation, else a new one in its folder's project. */
  private async adoptTab(tabId: string): Promise<void> {
    const tm = this.host.getTabManager()
    const tab = tm.getTab(tabId)
    if (this.disposed || !tab || this.tabToKamin.has(tabId)) return
    const conversationId = tab.conversationId ?? null
    // Prefer an existing row for this conversation. A displaced tab that
    // has moved on to another conversation gets its own row.
    let owner = conversationId
      ? kaminide.sessions.all.find((s) => readBridgeMeta(s.metadata)?.conversationId === conversationId)
      : undefined
    let displaced: string | undefined
    if (owner) {
      const previous = this.kaminToTab.get(owner.id)
      if (previous && previous !== tabId && tm.getTab(previous)?.conversationId === conversationId) return
      if (previous && previous !== tabId) {
        this.forgetTab(previous)
        if (tm.getTab(previous)) displaced = previous
      }
    }
    if (!owner) {
      const cwd = tab.config.cwd
      const project = cwd ? kaminide.sessions.projects.find((p) => p.folderPath === cwd) : undefined
      this.adopting = tabId
      try {
        owner = await kaminide.sessions.createSession(project ? { projectId: project.id } : {})
      } finally {
        this.adopting = null
      }
      if (this.disposed || !tm.getTab(tabId)) return
      await kaminide.sessions.updateSession(owner.id, {
        metadata: { bridge: bridgeMetaFor(conversationId, tab.config.cwd ?? null, tab.connection.getEngine()) },
        ...(tab.sessionTitle ? { name: tab.sessionTitle } : {}),
      })
    }
    if (displaced) {
      const other = displaced
      this.adoptions = this.adoptions.then(() => this.adoptTab(other)).catch((error) =>
        console.warn('[sessions] Could not give a chat its KaminIDE session', error))
    }
    if (this.disposed || !tm.getTab(tabId)) return
    if (!this.tabToKamin.has(tabId)) this.bind(owner.id, tabId)
    // The chat on screen is the highlighted session.
    if (tm.getActiveTabId() === tabId && kaminide.sessions.active?.id !== owner.id)
      kaminide.sessions.setActiveSession(owner.id)
  }

  private bind(kaminId: string, tabId: string): void {
    this.kaminToTab.set(kaminId, tabId)
    this.tabToKamin.set(tabId, kaminId)
    this.recovery?.save()
    this.drafts()?.bound(tabId)
    this.rememberChoice(tabId)
  }

  /** Keep the chat's model and effort on its session when they change. */
  private rememberChoice(tabId: string): void {
    const kid = this.tabToKamin.get(tabId)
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
    if (!s) return
    const tm0 = this.host.getTabManager()
    // The session being created for a chat (adoptTab) is that chat.
    if (this.adopting && !this.kaminToTab.has(s.id) && tm0.getTab(this.adopting)) {
      this.bind(s.id, this.adopting)
      tm0.switchTab(this.adopting)
      this.openChat()
      return
    }
    if (userOpened) this.closedSessions.delete(s.id)
    else if (this.closedSessions.has(s.id)) {
      this.openChat()
      return
    }
    const tm = this.host.getTabManager()
    const existing = this.kaminToTab.get(s.id)
    if (existing && tm.getTab(existing)) {
      if (userOpened) tm.attachDormant(existing, true)
      tm.switchTab(existing)
      this.openChat()
      return
    }
    const cfg = this.host.getConfigStore().get()
    if (!cfg.token) {
      this.openChat()
      return
    }

    const meta = readBridgeMeta(s.metadata)
    let record = this.record(s)
    if (!meta?.conversationId) {
      const draft = isAgentEngine(s.metadata?.bridgeEngine) ? { engine: s.metadata.bridgeEngine } : meta
      const choice = agentForNewChat(draft, this.pendingChoice, this.host.getConfigStore().getDefaultEngine())
      if (!draft?.engine) this.pendingChoice = null
      record = { ...record, ...choice }
    }
    const tabId = openSessionRecord(tm, { serverUrl: cfg.serverUrl, token: cfg.token }, record, { toRead: userOpened })
    // Legacy rows can share a conversation. A deduplicated resume returns
    // its existing tab without switching to it.
    const reused = this.tabToKamin.has(tabId)
    if (reused) this.forgetTab(tabId, true)
    this.bind(s.id, tabId)
    if (reused) {
      if (userOpened) tm.attachDormant(tabId, true)
      tm.switchTab(tabId)
    }
    this.openChat()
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
    this.resyncViews.clear()
    if (this.resyncTimer) {
      clearTimeout(this.resyncTimer)
      this.resyncTimer = null
    }
    if (this.warmTimer) {
      clearTimeout(this.warmTimer)
      this.warmTimer = null
    }
    for (const t of this.prefillTimers) clearTimeout(t)
    this.prefillTimers.clear()
    for (const d of this.subs.splice(0).reverse()) d.dispose()
  }
}
