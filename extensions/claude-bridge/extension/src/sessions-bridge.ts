// Binds KaminIDE-native sessions ↔ Claude conversations (no duplicate session
// list). When a KaminIDE session becomes active, resume/create its Claude
// conversation and reveal the chat panel; bind the conversationId + AI-generated
// title back onto the session (metadata/name) so the native session row owns the
// identity. See docs/BRIDGE_VSIX_INTEGRATION.md.
import * as kaminide from 'kaminide'
import type { KaminSession } from 'kaminide'
import type { BridgeHost } from './bridge-host'
import type * as vscode from 'vscode'
import { ipcMain } from '@kaminide/host-compat'
import { ConnectionManager } from './main/ws/connection-manager'
import { closeConversationTabs, deleteConversationOnServer } from './main/conversation-delete'
import { setSessionActivateHandler } from './session-activation'
import { getDisplayedTab, onDisplayedTabChange } from './displayed-tab'
import { agentForNewChat, bridgeMetaFor, readBridgeMeta, type AgentChoice, type BridgeMeta } from './agent-session'
import { isAgentEngine } from './shared/types'
import { NativeRespawnState } from './native-respawn-state'
import { sessionDraftChats } from './native-draft-chats'
import type { NativeDrafts } from './main/ipc/drafts'
import { openSessionRecord, sessionChoice, type SessionRecord } from './session-record'
import { catchUp } from './catch-up'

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
  // Последние опубликованные значения — дедуп широковещательных апдейтов.
  private readonly lastStatus = new Map<string, string>()
  private readonly lastWorking = new Map<string, boolean>()
  private readonly lastChoice = new Map<string, string>()
  // Tabs whose working-state is now driven by the CLI's lifecycle hooks; once a
  // tab is in here the flappy OSC fallback is ignored for its bridgeWorking dot.
  private readonly hookDrivenTabs = new Set<string>()
  private readonly subs: kaminide.Disposable[] = []

  private recovery: NativeRespawnState | undefined
  constructor(
    private readonly host: BridgeHost,
    private readonly openChat: () => void,
    private readonly storageDir?: string,
  ) {}

  install(): void {
    // Bind Claude conversationId + AI title back onto the owning KaminIDE session.
    const prevConv = ConnectionManager.onConversationId
    ConnectionManager.onConversationId = (tabId, conversationId) => {
      prevConv?.(tabId, conversationId)
      const kid = this.tabToKamin.get(tabId)
      if (!kid) return
      const tm = this.host.getTabManager()
      const cwd = tm.getTab(tabId)?.config.cwd ?? null
      const meta = bridgeMetaFor(conversationId, cwd, tm.getConnection(tabId)?.getEngine())
      void kaminide.sessions.updateSession(kid, {
        metadata: { bridge: meta },
        ...(conversationId === null ? { name: 'New conversation' } : {}),
      })
    }
    ConnectionManager.onWorkspacePermission = (tabId, mode) => {
      const kid = this.tabToKamin.get(tabId)
      if (kid)
        void kaminide.sessions.updateSession(kid, {
          metadata: {
            bridgeWorkspacePermission: mode,
            bridgePermissionSelection: this.host.getTabManager().getConnection(tabId)?.getPermissionSelection() ?? null,
          },
        })
      this.recovery?.save()
    }
    // The model and effort a chat runs with are kept on its session, as the
    // browser keeps them in its open set, so a reopened chat runs on them again.
    const prevInfo = ConnectionManager.onSessionInfo
    ConnectionManager.onSessionInfo = (tabId, effort, model) => {
      prevInfo?.(tabId, effort, model)
      this.rememberChoice(tabId)
    }
    const prevTitle = ConnectionManager.onSessionTitle
    ConnectionManager.onSessionTitle = (tabId, title) => {
      prevTitle?.(tabId, title)
      const kid = this.tabToKamin.get(tabId)
      if (kid && title) void kaminide.sessions.updateSession(kid, { name: title })
    }

    // Mirror connection status + working state onto the owning KaminIDE session's
    // metadata → the native session row shows a coloured/pulsing status dot.
    // (Shallow-merged keys, so each preserves the other + the bound conversation.)
    ConnectionManager.onStatus = (tabId, status) => {
      const kid = this.tabToKamin.get(tabId)
      if (!kid) return
      // Только СМЕНА значения: каждый updateSession рассылает всем клиентам
      // полный снапшот сессий, а статус повторяется на каждом чихе сокета —
      // с тёплым пулом (6 живых сессий) это был постоянный широковещательный шум.
      if (this.lastStatus.get(tabId) === status) return
      this.lastStatus.set(tabId, status)
      void kaminide.sessions.updateSession(kid, { metadata: { bridgeStatus: status } })
    }
    ConnectionManager.onActivity = (tabId, working, hookDriven) => {
      // Deterministic hooks (UserPromptSubmit→working, Stop→idle) beat the OSC
      // spinner heuristic: once a tab has emitted a hook event, drop its flappy
      // OSC fallback so the native session-row dot doesn't blink off mid-turn.
      if (hookDriven) this.hookDrivenTabs.add(tabId)
      else if (this.hookDrivenTabs.has(tabId)) return
      const kid = this.tabToKamin.get(tabId)
      if (!kid) return
      if (this.lastWorking.get(tabId) === working) return // см. onStatus
      this.lastWorking.set(tabId, working)
      void kaminide.sessions.updateSession(kid, { metadata: { bridgeWorking: working } })
    }

    // Activate the owning KaminIDE session for a tab. Two callers: the
    // "session finished" toast's Open action, and a switch made in the
    // webview's own tab strip — which otherwise moved the Bridge tab while the
    // host's session list and titlebar stayed highlighting the session the user
    // had just left.
    setSessionActivateHandler((tabId) => {
      const kid = this.tabToKamin.get(tabId)
      if (kid) kaminide.sessions.setActiveSession(kid)
    })

    // Publish whether the chat has caught up with the active session, so host
    // surfaces can show a switch in progress instead of silently claiming the
    // new session while the old transcript is still on screen. Fires from both
    // ends of the gap: the switch that opens it, and the report that closes it.
    this.subs.push({ dispose: onDisplayedTabChange(() => this.publishDisplayGap()) })

    this.subs.push(
      kaminide.sessions.onDidChangeActiveSession((s) => {
        this.onActive(s, false, true)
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
    ipcMain.on('agent:new-session', (_event: unknown, engine: unknown, model: unknown) => {
      void this.openAgentChat(engine, model).catch(() => {
        this.pendingChoice = null
      })
    })
    ipcMain.on('set-config', () => {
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
    tm0.onTabClosing = (tab) => {
      prevClosing?.(tab)
      this.noteTabClosed(tab.id)
    }
    // The session strip is the one list of chats. A chat opened from the chat
    // view itself (createTab, a resumed saved conversation) had no session
    // there: the strip kept highlighting the chat the user had left. Whoever
    // opens a tab here binds it right away; any other tab is adopted.
    const prevCreated = tm0.onTabCreated
    tm0.onTabCreated = (tab) => {
      prevCreated?.(tab)
      queueMicrotask(() => {
        if (this.tabToKamin.has(tab.id)) return
        this.adoptions = this.adoptions.then(() => this.adoptTab(tab.id)).catch((error) =>
          console.warn('[sessions] Could not give a chat its KaminIDE session', error))
      })
    }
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
    // Cold start restores the chat dormant: its history shows, but no CLI is
    // started or attached until the user acts in it. A copied profile otherwise
    // silently joined whatever live conversation the stored id named.
    if (!this.host.getTabManager().getActiveTabId()) this.onActive(kaminide.sessions.active, !respawned)
    this.recovery?.save()
    // BR-05A: a respawn already restored the user's tab set, warm tabs included.
    // The warm pool is for a cold start; running it again here added up to
    // WARM_POOL_MAX more tabs per respawn, including sessions the user closed.
    if (!respawned) this.scheduleWarmRestore()
  }

  // ─── Warm pool ────────────────────────────────────────────────────────────
  // Sessions live continuously on the extension backend: every OPEN session —
  // not just the active one — gets its tab (WS + server session + transcript
  // cache) restored shortly after boot, in the background. Switching to one is
  // then a pointer flip the webview renders from its per-session store in
  // milliseconds, instead of a cold connect+replay with a loading screen.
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
      // Already warm (live tab) → nothing to do.
      .filter((s) => {
        const t = this.kaminToTab.get(s.id)
        return !(t && tm.getTab(t))
      })
      // Only sessions with a bound conversation can be resumed.
      .filter((s) => !!(s.metadata?.bridge as BridgeMeta | undefined)?.conversationId)
      .sort((a, b) => b.lastOpened - a.lastOpened)
      .slice(0, WARM_POOL_MAX)
    // Создание фоновых табов дёшево (без connect) — все сразу.
    for (const s of candidates) {
      const tabId = openSessionRecord(tm, { serverUrl: cfg.serverUrl, token: cfg.token }, this.record(s), {
        background: true,
        dormant: true,
      })
      if (tabId) this.bind(s.id, tabId)
    }
    // Staggered webview pre-fill from the disk mirror (see PREFILL_*). If the
    // user switched to a tab meanwhile, the replay dedups in the store.
    candidates.forEach((s, i) => {
      const t = setTimeout(
        () => {
          this.prefillTimers.delete(t)
          const tabId = this.kaminToTab.get(s.id)
          const conn = tabId ? this.host.getTabManager().getConnection(tabId) : undefined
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
        PREFILL_START_MS + i * PREFILL_STAGGER_MS,
      )
      this.prefillTimers.add(t)
    })
  }

  private readonly prefillTimers = new Set<ReturnType<typeof setTimeout>>()

  /** Ask the CLI to regenerate this session's title from the chat (old-Bridge
   *  "Auto-rename"). Clears the user's name-sticky flag first so the AI title
   *  the CLI emits next is allowed to land (see host updateSession guard), then
   *  injects `/rename` into the live PTY. No-op if the session has no live tab. */
  private regen(tabId: string, kaminId: string | undefined): void {
    const tm = this.host.getTabManager()
    if (!tm.getTab(tabId)) return
    if (kaminId) void kaminide.sessions.updateSession(kaminId, { metadata: { nameSetByUser: false } })
    this.host.cmdRegenerateTitle(tabId)
  }
  /** From the native session context menu (host renderer → command). */
  regenerateTitleByKamin(kaminId: string): void {
    const tabId = this.kaminToTab.get(kaminId)
    if (tabId) this.regen(tabId, kaminId)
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
      // the last switch, its chat's replay, and what still waits for an answer
      // or has a delivery state.
      const tabId = this.host.getTabManager().activeSwitch().tabId
      catchUp(this.host, targets, { list: true, switched: true, delivery: true,
        ...(tabId ? { transcript: { tabId, source: 'replay' as const } } : {}) })
    }, 300)
  }
  private resyncTimer: ReturnType<typeof setTimeout> | null = null
  private readonly resyncViews = new Set<vscode.Webview>()

  /** Drop the kamin↔tab mapping (+ hook-driven flag) for a tab we just tore
   *  down. Reactivation goes back through `onActive`, which — finding no live
   *  tab — resumes the conversation fresh from the session's stored metadata. */
  private forgetTab(tabId: string): void {
    const kid = this.tabToKamin.get(tabId)
    this.tabToKamin.delete(tabId)
    if (kid !== undefined) this.kaminToTab.delete(kid)
    this.hookDrivenTabs.delete(tabId)
    this.lastChoice.delete(tabId)
  }

  /** Explicit user-confirmed deletion of a KaminIDE session: deletes the
   *  conversation on the Bridge server FIRST, by the client's token and with
   *  no need for a connected chat; only once the server confirms does it drop
   *  the local saved entry and session. An id naming no session is refused.
   *  The chat being deleted is closed first: the server deletes only a
   *  conversation no CLI runs, and waits for the one this close ends.
   *  Snapshot diffs (`onSessionsChanged` `e.removed`) never delete server data. */
  async deleteSession(kaminSessionId: string): Promise<{ ok: boolean; error?: string }> {
    const tm = this.host.getTabManager()
    const s = kaminide.sessions.all.find((x) => x.id === kaminSessionId)
    const tabId = this.kaminToTab.get(kaminSessionId)
    const tab = tabId ? tm.getTab(tabId) : undefined
    if (!s && !tab) return { ok: false, error: 'This conversation no longer exists.' }
    const conversationId = readBridgeMeta(s?.metadata)?.conversationId ?? tab?.conversationId
    if (tabId && tab) {
      tm.closeTab(tabId)
      this.forgetTab(tabId)
    }
    if (conversationId) {
      closeConversationTabs(tm, conversationId)
      const connection = () => tm.getFirstConnection() ?? null
      let result: { ok: boolean; error?: string }
      try {
        result = await deleteConversationOnServer(this.host.getConfigStore().get(), conversationId, connection)
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'The conversation was not deleted.' }
      }
      if (!result.ok) return { ok: false, error: result.error ?? 'The conversation was not deleted.' }
      this.host.getConfigStore().removeSavedSession(conversationId)
    }
    kaminide.sessions.deleteSession(kaminSessionId)
    return { ok: true }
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
    }
    // A deleted chat takes its draft with it, open in a tab or not.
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

  /** Mark the ACTIVE session as showing-or-not. Only the active one can be in
   *  the gap: every other session's chat is not on screen at all, so a stale
   *  flag left on it would render as a permanent spinner nothing would clear. */
  private publishDisplayGap(): void {
    const tm = this.host.getTabManager()
    const activeTab = tm.getActiveTabId()
    if (!activeTab) return
    const kid = this.tabToKamin.get(activeTab)
    if (!kid) return
    const showing = getDisplayedTab() === activeTab
    if (this.lastPublishedGap === `${kid}:${String(showing)}`) return
    this.lastPublishedGap = `${kid}:${String(showing)}`
    void kaminide.sessions.updateSession(kid, { metadata: { bridgeShowing: showing } })
  }

  private lastPublishedGap = ''

  /** Native sessions whose chat tab was closed. Only the user opening the
   *  session again brings the tab back; the warm pool and a config change do not. */
  private readonly closedSessions = new Set<string>()

  /** A tab closed (by anyone): drop its mapping and keep its session closed. */
  noteTabClosed(tabId: string): void {
    const kid = this.tabToKamin.get(tabId)
    if (kid !== undefined) this.closedSessions.add(kid)
    this.forgetTab(tabId)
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
    if (!tab || this.tabToKamin.has(tabId)) return
    const conversationId = tab.conversationId ?? null
    // One conversation, one row: KaminIDE keeps one session per conversation
    // at its next start and drops the others with their chats. The row that
    // carries this conversation is this chat's, even when it is still bound
    // to a tab that has moved on to another conversation (one tab per
    // conversation, so its tab cannot hold this one); that tab gets its own row.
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
    if (!tm.getTab(tabId)) return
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
    const choice = sessionChoice(this.host.getTabManager().getTab(tabId))
    const key = `${kid}:${JSON.stringify(choice)}`
    if (!kid || !Object.keys(choice).length || this.lastChoice.get(tabId) === key) return
    this.lastChoice.set(tabId, key)
    void kaminide.sessions.updateSession(kid, {
      metadata: { ...(choice.model ? { bridgeModel: choice.model } : {}), ...(choice.effort ? { bridgeEffort: choice.effort } : {}) },
    })
  }

  private drafts(): NativeDrafts | undefined {
    return (this.host as Partial<Pick<BridgeHost, 'getDrafts'>>).getDrafts?.()
  }

  private onActive(s: KaminSession | undefined, restoring = false, userOpened = false): void {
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
      // A new chat starts on the engine the user chose for it.
      const choice = agentForNewChat(meta, this.pendingChoice, this.host.getConfigStore().getDefaultEngine())
      if (!meta?.engine) this.pendingChoice = null
      record = { ...record, ...choice }
    }
    const tabId: string | null = openSessionRecord(
      tm,
      { serverUrl: cfg.serverUrl, token: cfg.token },
      record,
      restoring ? { dormant: true } : {},
    )
    if (tabId) this.bind(s.id, tabId)
    this.openChat()
  }

  /** "Open a GPT chat" (or back to Claude) from the model selector: a new
   *  KaminIDE session in the active project whose chat starts on that engine.
   *  The choice is also held in memory because the host may activate the new
   *  session before its metadata is written. */
  private pendingChoice: AgentChoice | null = null

  async openAgentChat(engine: unknown, model: unknown): Promise<void> {
    // Any engine the server's registry describes, not a list fixed in this build.
    if (!isAgentEngine(engine) || !ConnectionManager.engines.some((info) => info.id === engine)) return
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
    ConnectionManager.onWorkspacePermission = null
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
    for (const d of this.subs) d.dispose()
  }
}
