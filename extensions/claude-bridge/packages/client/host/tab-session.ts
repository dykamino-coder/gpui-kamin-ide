// The session of one chat tab, put together from its parts. A host never sees
// it: SessionTab is what a host holds, the parts are what this hands frames
// and calls to.
import { attentionFor } from '@kamin/bridge-contracts/attention'
import type { ClientMessage, ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import { emitPageEvent, tabEventPublisher } from '@kamin/bridge-contracts/page-events'
import { KNOWN_ENGINES, LEGACY_ENGINE, undescribedEngine, type ConnectionConfig } from '@kamin/bridge-contracts/types'
import { SessionCore } from '../session/core.js'
import type { ConversationIdentity } from '../session/identity.js'
import type { TabEngine } from '../session/tab-engine.js'
import type { TabPermissions } from '../session/tab-permissions.js'
import type { SessionLink } from '../transport/link.js'
import type { ChatHistoryStore } from './chat-history-store.js'
import { rememberTail } from './muted-tail.js'
import { nextState } from './connection-state.js'
import type { ConversationDeletion } from './deletion.js'
import { LeftCards } from './left-cards.js'
import type { TabElicitations } from './elicitations.js'
import { FrameIdentity } from './frame-identity.js'
import { createHandlerCtx } from './handler-ctx.js'
import { OpenTurn } from './open-turn.js'
import { ReconnectResync } from './reconnect-resync.js'
import { RefusalRestores } from './refusal-restores.js'
import type { ServerFrame } from './server-frame-types.js'
import { SessionHelpSnapshots } from './session-help-snapshots.js'
import { SessionIdleTracker } from './session-idle-tracker.js'
import { StoredHistory } from './stored-history.js'
import type { SessionTabPorts, TabCommandsView, TabSocket, TabTodos, TabView } from './session-tab-ports.js'
import { TabActivity } from './tab-activity.js'
import type { ExtendedConnectionState, TabConnection } from './tab-connection.js'
import type { TabConsole } from './tab-console.js'
import { tabCoreHost } from './tab-core-host.js'
import { disconnectTab, failTabSession, type DisconnectOptions } from './tab-end.js'
import { handleTabFrame, tabFrameHost } from './tab-frame-host.js'
import type { TabHooks } from './tab-hooks.js'
import { tabConnection, tabConsole, tabDeletion, tabElicitations, tabEngine, tabHistory, tabPermissions } from './tab-parts.js'
import { TabStart } from './tab-start.js'
import { TabTools } from './tab-tools.js'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** What a host opens a tab with. */
export interface TabOpening {
  conversationId?: string | undefined
  permission?: unknown
  selection?: unknown
}

export class TabSession<S extends TabSocket = TabSocket> {
  /** The session protocol: link, desk, conversation identity, held refusals (@kamin/bridge-client). */
  readonly core: SessionCore<S, ServerMessage>
  readonly connection: TabConnection
  readonly start: TabStart<S>
  readonly tools: TabTools
  readonly history: ChatHistoryStore
  /** The history of the chat while the person keeps it disconnected. */
  readonly stored: StoredHistory<S>
  readonly engine: TabEngine
  readonly permissions: TabPermissions
  readonly commands: TabCommandsView
  readonly idle: SessionIdleTracker
  readonly activity = new TabActivity((stop) => emitPageEvent(this.window.webContents, 'session:stop', this.tabId, stop))
  readonly turn = new OpenTurn()
  readonly restores = new RefusalRestores()
  /** The chat's console between the server and the views that draw it. */
  readonly console: TabConsole
  /** The questions this session asked and the person has not answered yet. */
  readonly elicitations: TabElicitations
  /** Its open cards whose calls have ended. */
  readonly left = new LeftCards(() => this.history.orderedEntries())
  readonly deletion: ConversationDeletion
  todos: TabTodos
  settingsDir: string | null = null
  disposed = false
  hibernating = false
  /** No view draws this tab now. */
  muted = false
  /** The server ends a session with `session:closed`, after its SessionEnd hooks. */
  endsWithReceipt = false
  private shown = false
  get wasShown(): boolean { return this.shown }
  private resumeTail: ReturnType<typeof rememberTail>
  private readonly frames = new FrameIdentity()
  private readonly resync = new ReconnectResync()
  private readonly help: SessionHelpSnapshots<readonly unknown[]>

  constructor(
    public config: ConnectionConfig,
    readonly window: TabView,
    readonly tabId: string,
    readonly ports: SessionTabPorts<S>,
    readonly tabHooks: TabHooks<never>,
    { conversationId, permission, selection }: TabOpening,
    /** The session is authenticated; the host hears of it with its own tab. */
    readonly authenticated: () => void,
  ) {
    const views = window.webContents
    this.connection = tabConnection(this)
    this.start = new TabStart(this)
    this.console = tabConsole(this)
    this.elicitations = tabElicitations(this)
    this.deletion = tabDeletion(this)
    this.help = new SessionHelpSnapshots(ports.helpCard)
    this.todos = ports.todos(conversationId ? () => this.history.cachedJsonlEntries : undefined)
    this.tools = new TabTools(this as unknown as TabSession)
    this.permissions = tabPermissions(this, permission, selection, conversationId !== undefined)
    this.engine = tabEngine(this)
    this.history = tabHistory(this)
    this.stored = new StoredHistory(this)
    this.commands = ports.commands(tabId, tabEventPublisher(views, tabId), () => this.tools.reporter.changed())
    this.core = new SessionCore(tabCoreHost(this), ports.socket, conversationId ?? null, (entry) => ports.recordIdentity?.(tabId, entry))
    this.idle = new SessionIdleTracker((rawTitle, status) => {
      this.permissions.retryPermissionChoice()
      if (status !== 'command' && attentionFor({ kind: 'turn-end', status })) tabHooks.onSessionIdle?.(tabId, rawTitle)
    })
  }

  get ws(): S | null {
    return this.core.link.socket
  }
  get link(): SessionLink<S, ServerMessage> {
    return this.core.link
  }
  get identity(): ConversationIdentity {
    return this.core.identity
  }

  /** First reveal pulls its snapshot. A returning tab may have missed only live text. */
  setMuted(muted: boolean): void {
    const { history } = this
    const returning = !muted && this.muted && this.shown
    if (muted && !this.muted && this.shown) this.resumeTail = rememberTail(history)
    this.muted = muted
    history.batcher.setMuted(muted)
    if (muted) return
    const resume = this.resumeTail
    this.resumeTail = undefined
    this.shown = true
    const count = history.batcher.missedMainRows
    const behind = history.batcher.takeWithheld()
    const withheld = history.streams.takeWithheld()
    if (!returning) return
    if (behind && !resume?.(count)) return history.replayJsonlToRenderer()
    for (const entry of withheld) emitPageEvent(this.window.webContents, 'streaming-entry', this.tabId, entry)
  }

  socketOpened(sock: S): void {
    this.console.opened()
    this.setState({ status: 'connected' })
    // Suppress the "Session finished" toast for the attach-replay window: the
    // server resends cached status (possibly a stale isWorking:true) right after
    // open, whose working→idle would otherwise fire a bogus toast on session open.
    this.idle.armSettle()
    // Only for the chat on screen: another one brings what it missed when it is shown.
    if (this.resync.opened(!this.muted)) {
      try { emitPageEvent(this.window.webContents, 'bridge:reconnected', this.tabId) } catch { /* window gone */ }
    }
    // Defer session:create/resume until the external MCP servers have settled (see whenExternalToolsReady).
    // The gate is bounded and resolves instantly on a warm start / reconnect,
    // so this never actually waits except on the first cold-launch session.
    void this.start.begin(sock)
    if (this.ws === sock) void Promise.resolve().then(() => this.ws === sock && this.ports.shells.prewarm()).catch(() => {})
  }

  /** Update the state and tell the views and the host. */
  setState(state: ExtendedConnectionState): void {
    this.enterState(state)
    this.connection.publishState()
  }

  /** The state without telling the views: another one follows in the same step. */
  enterState(state: ExtendedConnectionState): void {
    const { connection, link, history, tools } = this
    const next = nextState(connection.state, state, this.identity.hold !== null, link.intentional)
    if (next.status !== 'authenticated' || next.sessionId !== connection.state.sessionId) {
      this.resumeTail = undefined
      history.stopImageProgress()
      history.streams.clearCompaction()
    }
    connection.become(next)
    if (next.status === 'authenticated') {
      link.confirmed()
      if (next.sessionId) {
        tools.mcp.confirmed(next.sessionId)
        tools.reporter.report()
      }
    } else {
      this.commands.reset()
      tools.mcp.lost()
      this.activity.stop.broke()
    }
  }

  disconnect(opts: DisconnectOptions = {}): void {
    disconnectTab(this, opts)
  }

  failSession(error: string, awaitClosed = false, reason?: ExtendedConnectionState['engineRefusal']): void {
    failTabSession(this, error, awaitClosed, reason)
  }

  /** Whether the frame was handed to an open socket of this session. */
  send(msg: ClientMessage): boolean { return this.core.send(msg) }

  /** A message of the user. None waits for, or is refused by, component publication
   *  (main's contract for every engine): expansion uses the server's current snapshot,
   *  and a slash message only refreshes it in the background for later commands. */
  submitText(text: string, submissionId?: string, original?: unknown, journaled = false): boolean {
    if (/^\s*\//.test(text))
      void this.ports.refreshComponents(this.config).catch((error) =>
        console.warn(`[sync] Background component publication failed: ${errorText(error)}`),
      )
    return this.core.desk.submit(text, submissionId, original, journaled)
  }

  /** The todo list of the session that ended stays with it. */
  renewTodos(): void {
    this.todos = this.todos.nextSession()
  }

  dispatchMessage(msg: ServerMessage): void {
    if (this.disposed) return
    const helpInfo = (id = this.engine.engine ?? LEGACY_ENGINE) =>
      this.tabHooks.engines.find((info) => info.id === id) ?? KNOWN_ENGINES.find((info) => info.id === id) ?? undescribedEngine(id)
    const skills = () => this.ports.skills(this.window, this.tabId)
    if (this.help.intercept(msg, helpInfo, skills, (card) => this.dispatchMessage({ ...msg, ...card } as ServerMessage))) return
    if (msg.type === 'session:not-running') return this.start.notRunning()
    if (msg.type === 'session:created' && !this.start.accepts(msg.engine, msg.engineNotice)) return
    // Handoff, receipts and a resume the server could not find are the core's.
    const own = this.core.receive(msg)
    if (!own) return
    msg = own
    // One admission for every client (session/admission.ts); dropped stream frames are logged once per kind.
    if (!this.core.admit(msg, (frame) => this.frames.accept(frame as never, this.connection.state))) return

    if (this.start.hooks.receive(msg as Parameters<TabStart<S>['hooks']['receive']>[0])) return
    if (msg.type === 'session:created' || msg.type === 'session:started') {
      this.endsWithReceipt = msg.sessionEndProtocol === 1
    }
    if (msg.type === 'session:created' || msg.type === 'session:restarted' || msg.type === 'session:started') {
      this.start.opened(msg)
      this.console.started(msg)
      this.tools.mcp.owner = msg.mcpTaskOwner
    }
    if (msg.type === 'session:activity' && msg.hibernation) this.start.sleepChanged(msg.hibernation)
    this.turn.receive(msg)
    if (msg.type === 'commands:request') return this.tools.reporter.report(true)
    if (this.commands.receiveFrame(msg, this.connection.state.sessionId) || this.tools.mcp.receive(msg)) return
    handleTabFrame(msg as ServerFrame, createHandlerCtx(tabFrameHost(this, msg)))
    if (msg.type === 'session:conversation-id' || msg.type === 'session:restarted') this.core.releaseHistory((frame) => this.dispatchMessage(frame))
  }
}
