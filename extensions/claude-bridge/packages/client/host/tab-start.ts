// How a chat tab starts its session on the server: when, with which history
// and tools, and when a chat off screen is left asleep instead.
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type { AgentEngine } from '@kamin/bridge-contracts/types'
import { isChatStoredEntry } from '../session/chat-stored-entries.js'
import { ConfigHandshake, type PrepareSnapshot } from '../session/config-handshake.js'
import { historyStart } from '../session/history.js'
import { sessionStartFrame } from '../session/start.js'
import { needsReplayPage } from '../session/tools-projection.js'
import { SOCKET_OPEN } from '../transport/socket.js'
import { MIRROR_PAINT_RECORDS } from './chat-history-mirror.js'
import { hostStartFields } from './session-start-fields.js'
import type { TabSocket } from './session-tab-ports.js'
import type { TabSession } from './tab-session.js'

export class TabStart<S extends TabSocket> {
  /** Uploads this machine's hooks for the session; false: the upload failed. */
  upload: PrepareSnapshot | undefined
  /** The hook upload of a session start (@kamin/bridge-client). */
  readonly hooks: ConfigHandshake<S>
  /** The next start only shows the chat (startAsleep); the user's act or a started session ends it. */
  toRead = false
  /** The next start runs no engine, whatever waits for one: a message wakes the chat. */
  private asleep = false
  /** The chat was last opened with no engine, and none has started since. */
  private opensAsleep = false
  /** The socket that has said how the chat starts. */
  private said: S | null = null
  /** Until the first turn, opening this same chat is still a create on the wire. */
  private requested: AgentEngine | undefined

  constructor(private readonly tab: TabSession<S>) {
    this.hooks = new ConfigHandshake<S>({
      prepare: (explain) => this.upload?.(explain) ?? Promise.resolve(false),
      changed: () => {
        tab.connection.changed()
        if (!this.hooks.pending && tab.connection.authenticated && !tab.identity.hold)
          tab.core.desk.flush(tab.identity.conversationId)
      },
      socket: () => tab.ws,
      current: (sock) => this.live(sock),
      send: (frame) => tab.core.sendRaw(frame),
    })
  }

  /** Send the initial session:create/resume once external MCP tools are ready,
   *  so the CLI builds its context with the complete tool set (no mid-turn
   *  deferred-tools churn). Bounded wait — instant on warm start / reconnect. */
  async begin(sock: S): Promise<void> {
    const { tab, hooks } = this
    const { tabHooks, history, tools } = tab
    const catalog = tabHooks.hostTools
    const discovery = catalog?.prepare()
    try { await tabHooks.whenExternalToolsReady?.() } catch { /* proceed with whatever connected */ }
    if (discovery) await discovery
    if (!this.live(sock)) return
    // A reopened chat does not wait for the hook upload: the server shows its
    // history at once and starts the CLI after `session:config-ready`.
    const stored = tab.identity.conversationId && !tab.identity.pendingNewConversation
    const configPending = !!this.upload && !!stored
    if (configPending) hooks.await(sock)
    // Warm tabs and reconnects can enter here without TabManager's initial
    // upload. Its successful sync is debounced; a failed upload gets a retry.
    else if (this.upload && !(await hooks.prepare(sock))) return
    const host = catalog?.current
    const cold = history.cachedJsonlEntries.length === 0
    const resume = stored && !(cold && tab.ports.respawned)
    const cursor = resume ? await history.getMirrorCursor() : null
    const needsPage = cold && cursor && needsReplayPage(await history.mirror?.readTail(MIRROR_PAINT_RECORDS, isChatStoredEntry) ?? [])
    // A reconnect may have swapped the socket during the reads.
    if (!this.live(sock)) return
    tools.catalog = host
    const { token, cwd } = tab.config
    const shared = hostStartFields(this.basePrompt(), tabHooks.getExternalToolSchemas?.(cwd) ?? [], host)
    tab.identity.starting()
    this.said = sock
    const policyFields = { ...tab.permissions.startFields(), ...tab.engine.startFields() }
    const resumeId = tab.identity.resumeTarget()
    this.requested = resumeId ? undefined : policyFields.engine
    if (resumeId) {
      const taskOwner = tools.mcp.owner
      const attach = this.mayStayAsleep()
      this.opensAsleep = !attach && this.startsAsleep()
      tab.core.sendRaw({ ...(attach ? { attachOnly: true, taskOwner }
        : this.opensAsleep ? { startAsleep: true, taskOwner } : {}),
        ...sessionStartFrame({ token, cwd, conversationId: resumeId, history: historyStart(cursor, !!needsPage), fields: {
        ...policyFields,
        ...(configPending ? { configPending: true as const, configOnAttach: true as const } : this.hookFields()),
        ...shared,
      } }) })
    } else {
      tab.core.sendRaw(sessionStartFrame({ token, cwd, previousSessionId: tab.core.authenticatedSessionId, fields: {
        ...policyFields,
        ...this.hookFields(),
        ...shared,
      } }))
    }
    tab.link.armEstablish()
  }

  /** Older servers substitute a signed-in engine at create. Reject it before
   *  adoption, queue replay or recording a new engine on the tab. A resume
   *  instead follows the engine of its stored transcript. */
  accepts(engine?: AgentEngine, notice?: string): boolean {
    const requested = this.requested
    this.requested = undefined
    if (!requested || !engine || requested === engine) return true
    const { tab } = this
    const reason = notice?.split(' This chat runs ')[0]?.trim()
    const error = reason || 'The server did not open the selected engine.'
    tab.core.sendRaw({ type: 'session:end' })
    tab.core.refused(error, false)
    tab.failSession(error, false, reason ? undefined : 'unavailable')
    return false
  }

  /** The person acts in a stored chat that has no session, without a word to its
   *  engine: they pick another one. The chat opens with no engine, now, whatever
   *  its last start ended with; a start of the engine they leave is not waited for. */
  openAsleep(): void {
    const { tab } = this
    if (tab.connection.authenticated || tab.identity.hold) return
    if (!tab.identity.resumeTarget()) {
      // An empty refused chat can still be moved by an explicit pick.
      if (tab.engine.leaves() && tab.core.heldRefusal && !tab.core.staysClosed()) tab.core.openNow()
      return
    }
    this.asleep = true
    // A socket on its way says so in its start.
    if (tab.ws && tab.ws !== this.said) return
    tab.core.openNow()
  }

  /** The person opened the menu of models, which is no act in the chat: one that another
   *  window holds, or that they disconnected, stays so, and the menu says it. */
  look(engine: AgentEngine): boolean {
    const { core, window, tabId } = this.tab
    const error = core.staysClosed()
    if (error) emitPageEvent(window.webContents, 'engine-models', tabId, { engine, models: [], noReply: true, error })
    else this.openAsleep()
    return !error
  }

  /** The chat has a session, or sleeps on the server. */
  opened(frame: { type: 'session:created'; cliPending?: boolean } | { type: 'session:started' | 'session:restarted' }): void {
    this.tab.hibernating = false
    // A socket can drop after the history arrives but before the sleep confirmation.
    if (frame.type !== 'session:created' || !frame.cliPending) this.toRead = false
    this.asleep = false
    if (frame.type !== 'session:created') this.opensAsleep = false
  }

  /** A visible chat can still be asleep. Carry that choice across socket loss,
   *  even when the server put a running chat to sleep after an idle interval. */
  sleepChanged(state: 'asleep' | 'waking' | 'awake'): void {
    this.tab.hibernating = state !== 'awake'
    this.toRead = state === 'asleep'
  }

  /** The chat's engine refused its start, or ended. A pick of another engine does not
   *  hang on that: the chat opens without it, and the pick goes out. False when there
   *  is no way on: the chat was opened so already, and `error` answers the pick. */
  goesOn(): boolean {
    const { engine } = this.tab
    const kept = !this.opensAsleep && engine.leaves()
    if (!engine.keepPick() || !kept) {
      engine.unsentPick = null
      return false
    }
    this.openAsleep()
    return true
  }

  private startsAsleep(): boolean {
    return this.asleep || this.tab.engine.leaves() || (this.toRead && this.nothingWaits())
  }

  /** Resume another saved conversation on the open socket. */
  resume(conversationId: string): void {
    const { tab } = this
    const basePrompt = this.basePrompt()
    const host = tab.tools.catalog ??= tab.tabHooks.hostTools?.current
    const { token, cwd, engine } = tab.config
    this.requested = undefined
    const pending = this.upload && tab.ws
    if (pending) this.hooks.await(pending)
    tab.link.send(sessionStartFrame({ token, cwd, conversationId, fields: {
      ...(engine ? { engine } : {}),
      ...(pending ? { configPending: true as const, configOnAttach: true as const } : this.hookFields()),
      ...(basePrompt ? { basePrompt } : {}),
      ...(host ? { host } : {}),
    } }))
  }

  /** The server does not run this session (it restarted). */
  notRunning(): void {
    const { tab } = this
    if (this.mayStayAsleep()) { tab.disconnect(); tab.tabHooks.onNotRunning?.(tab.tabId); return }
    tab.core.automatic = false // the user came to the tab meanwhile
    if (tab.ws) void this.begin(tab.ws)
  }

  /** After an automatic reconnect of a tab off screen that nothing waits on, a session
   *  the server no longer runs (it restarted) is not started again before the user acts. */
  private mayStayAsleep(): boolean {
    return this.tab.core.automatic && this.tab.muted && !!this.tab.tabHooks.onNotRunning && this.nothingWaits()
  }

  private nothingWaits(): boolean {
    const { tab } = this
    return !tab.turn.open && tab.core.desk.idle && !tab.tools.mcp.calls.size && !tab.engine.unsent
      && !tab.tabHooks.messageWaits?.(tab.tabId) && !tab.permissions.permissionPending() && !tab.tools.shells().some((shell) => shell.running)
  }

  private live(sock: S): boolean {
    return !this.tab.disposed && this.tab.ws === sock && sock.readyState === SOCKET_OPEN
  }

  private basePrompt(): string {
    return this.tab.tabHooks.getBasePrompt?.(this.tab.config.cwd) ?? ''
  }

  private hookFields() {
    return this.upload ? this.hooks.fields() : {}
  }
}
