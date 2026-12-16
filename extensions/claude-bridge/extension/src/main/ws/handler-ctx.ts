import type { ServerMessage } from '../../shared/mcp-protocol'
import type { ChatHistoryStore } from './chat-history-store'
import type { ExtendedConnectionState } from './connection-manager'
import type { HandlerCtx } from './handle-server-message'
import type { TabEngine } from './tab-engine'
import type { TabPermissions } from './tab-permissions'
import type { TabPort } from './tab-ports'

export interface CoreCtx {
  setState(state: ExtendedConnectionState): void
  scheduleReconnect(): void
  isIntentionallyDisconnected(): boolean
  noteSessionExit(): void
  noteIdentityConfirmed(): void
  identityCreated(): void
  adoptConversationId(id: string, revision?: number, sessionId?: string): boolean
  resetReconnectAttempt(): void
  terminateSessionWithError(error: string, awaitClosed?: boolean): void
  holdRefusal(error: string): void
  rejectConfiguration(error: string): void
  /** Reattach the session, restore history selection, then flush its queued input. */
  notifyAuthenticated(historyStarted: () => void): void
}

/** Host callbacks that remain in CM: renderer state, statics, MCP and elicitation bookkeeping. */
export type HandlerEvents = Pick<HandlerCtx,
  | 'activity' | 'markConsoleFrame' | 'setSettingsDir' | 'isRendererMuted'
  | 'notifyElicitationRequest' | 'settleElicitation' | 'notifySessionTitle'
  | 'notifyConversationId' | 'settleDeletion' | 'notifyAgentPreferences'
  | 'noteEngines' | 'notifyTreeUpdate' | 'trackActivityForIdle'
  | 'noteReplayCompleteForIdle' | 'notifyActivity' | 'handleMcpCall' | 'handleHookExecute'
>

export interface HandlerCtxHost {
  port: TabPort
  permissions: TabPermissions
  engine: TabEngine
  history: ChatHistoryStore
  core: CoreCtx
  events: HandlerEvents
  /** The current frame retains the existing created/started engine-switch distinction. */
  frame: ServerMessage
}

export function createHandlerCtx(host: HandlerCtxHost): HandlerCtx {
  const { port, permissions, engine, history, core, events, frame } = host
  return {
    ...events,
    window: port.window(),
    tabId: port.tabId(),
    batcher: history.batcher,
    setState: (state) => core.setState(state),
    terminateSessionWithError: (error, awaitClosed) => core.terminateSessionWithError(error, awaitClosed),
    holdRefusal: (error) => core.holdRefusal(error),
    rejectConfiguration: (error) => core.rejectConfiguration(error),
    setConversationId: (id, revision, sessionId) => core.adoptConversationId(id, revision, sessionId),
    scheduleReconnect: () => core.scheduleReconnect(),
    resetReconnectAttempt: () => core.resetReconnectAttempt(),
    noteSessionCreated: () => core.identityCreated(),
    noteSessionExit: () => core.noteSessionExit(),
    noteIdentityConfirmed: () => core.noteIdentityConfirmed(),
    clearJsonlCache: () => history.clearJsonlCache(),
    noteTranscriptFingerprint: (head) => history.noteTranscriptFingerprint(head),
    resetTranscriptMirror: () => {
      history.mirrorHead = null
      void history.mirror?.reset()
    },
    resolveDownload: (value) => history.download.response(value),
    beginDownload: (value) => history.download.begin(value),
    appendDownloadChunk: (value) => history.download.chunk(value),
    endDownload: (value) => history.download.end(value),
    pushJsonlCache: (entries, replay) => history.pushJsonlCache(entries, replay),
    getCachedJsonl: () => history.cachedJsonlEntries,
    streams: history.streams,
    pushSubagentCache: (key, agentName, agentId, entries) => {
      history.cachedSubagentEntries.push(key, agentName, agentId, entries)
    },
    setCachedJsonlStatus: (status) => { history.cachedJsonlStatus = status },
    setSegmentIndex: (index) => history.setSegmentIndex(index),
    isIntentionallyDisconnected: () => core.isIntentionallyDisconnected(),
    notifyAuthenticated: () => {
      permissions.onSessionStarted()
      core.notifyAuthenticated(() => history.onSessionStarted(frame))
    },
    noteUsage: (usage) => { history.lastUsage = usage },
    noteClaudePermissions: (value, id) => permissions.noteClaudePermissions(value, id),
    noteCollaboration: (value) => permissions.noteCollaboration(value),
    noteSessionEngine: (value, model) => {
      // A reconnect can replace a lost switch receipt. The old CLI's
      // session:started during startup cannot confirm or reject a switch.
      if (frame.type === 'session:created' && value) engine.settleEngineSwitch(value === engine.host.config.engine)
      engine.noteSessionEngine(value, model)
    },
    settleEngineSwitch: (ok) => engine.settleEngineSwitch(ok),
    notifySessionInfo: (effort, model) => engine.noteSessionInfo(effort, model, frame),
    notifyActivity: (working, hookDriven) => {
      if (hookDriven && !working) history.stopImageProgress()
      events.notifyActivity(working, hookDriven)
    },
  }
}
