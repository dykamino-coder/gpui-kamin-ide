// How a chat tab starts its session on the server: when, with which history
// and tools, and when a chat off screen is left asleep instead.
import { isChatStoredEntry } from '../session/chat-stored-entries.js'
import { ConfigHandshake } from '../session/config-handshake.js'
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
  upload: (() => Promise<boolean>) | undefined
  /** The hook upload of a session start (@kamin/bridge-client). */
  readonly hooks: ConfigHandshake<S>
  /** The next start only shows the chat (startAsleep); the user's act or a started session ends it. */
  toRead = false

  constructor(private readonly tab: TabSession<S>) {
    this.hooks = new ConfigHandshake<S>({
      prepare: () => this.upload!(),
      changed: () => tab.connection.changed(),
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
    else if (this.upload) {
      const ready = await this.upload().catch(() => false)
      if (!this.live(sock)) return
      hooks.synced(ready)
    }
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
    const policyFields = { ...tab.permissions.startFields(), ...tab.engine.startFields() }
    const resumeId = tab.identity.resumeTarget()
    if (resumeId) {
      const taskOwner = tools.mcp.owner
      tab.core.sendRaw({ ...(this.mayStayAsleep() ? { attachOnly: true, taskOwner }
        : this.toRead && this.nothingWaits() ? { startAsleep: true, taskOwner } : {}),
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

  /** Resume another saved conversation on the open socket. */
  resume(conversationId: string): void {
    const { tab } = this
    const basePrompt = this.basePrompt()
    const host = tab.tools.catalog ??= tab.tabHooks.hostTools?.current
    const { token, cwd, engine } = tab.config
    tab.link.send(sessionStartFrame({ token, cwd, conversationId, fields: {
      ...(engine ? { engine } : {}),
      ...this.hookFields(),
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
    return this.tab.ws === sock && sock.readyState === SOCKET_OPEN
  }

  private basePrompt(): string {
    return this.tab.tabHooks.getBasePrompt?.(this.tab.config.cwd) ?? ''
  }

  private hookFields() {
    return this.upload ? this.hooks.fields() : {}
  }
}
