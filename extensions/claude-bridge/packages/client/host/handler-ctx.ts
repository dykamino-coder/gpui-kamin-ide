import type { ChatHistoryStore } from './chat-history-store.js'
import { copyEnd } from './chat-history-mirror.js'
import type { ExtendedConnectionState } from '../session/tab-state.js'
import type { HandlerCtx } from './handler-types.js'
import type { TabEngine } from '../session/tab-engine.js'
import type { TabPermissions } from '../session/tab-permissions.js'
import type { TabPort } from '../session/tab-ports.js'

export interface CoreCtx {
  setState(state: ExtendedConnectionState): void
  scheduleReconnect(): void
  isIntentionallyDisconnected(): boolean
  noteSessionExit(code?: number): void
  noteIdentityConfirmed(): void
  adoptConversationId(id: string, revision?: number, sessionId?: string, continues?: unknown): boolean
  terminateSessionWithError(error: string, awaitClosed?: boolean, reason?: ExtendedConnectionState['engineRefusal']): void
  holdRefusal(error: string): void
  noteRefusal(error: string, retry: boolean): void
  rejectConfiguration(error: string): void
  pickGoesOn(): boolean
  /** Reattach the session, restore history selection, then flush its queued input. */
  notifyAuthenticated(historyStarted: () => void): void
}

/** Host callbacks that remain in CM: renderer state, statics, MCP and elicitation bookkeeping. */
export type HandlerEvents = Pick<HandlerCtx,
  | 'activity' | 'consoleOutput' | 'setSettingsDir' | 'isRendererMuted'
  | 'notifyElicitationRequest' | 'settleElicitation' | 'reconcileOpenRequests' | 'notifySessionTitle'
  | 'notifyConversationId' | 'settleDeletion' | 'notifyAgentPreferences'
  | 'noteEngines' | 'trackActivityForIdle'
  | 'noteReplayComplete' | 'noteLiveRows' | 'withheldRows' | 'notifyActivity' | 'handleMcpCall' | 'handleHookExecute'
>

export interface HandlerCtxHost {
  port: TabPort
  permissions: TabPermissions
  engine: TabEngine
  history: ChatHistoryStore
  core: CoreCtx
  events: HandlerEvents
  /** The current frame retains the existing created/started engine-switch distinction. */
  frame: { type: string }
}

export function createHandlerCtx(host: HandlerCtxHost): HandlerCtx {
  const { port, permissions, engine, history, core, events, frame } = host
  return {
    ...events,
    window: port.window(),
    tabId: port.tabId(),
    batcher: history.batcher,
    setState: (state) => core.setState(state),
    terminateSessionWithError: (error, awaitClosed, reason) => core.terminateSessionWithError(error, awaitClosed, reason),
    holdRefusal: (error) => core.holdRefusal(error),
    noteRefusal: (error, retry) => core.noteRefusal(error, retry),
    rejectConfiguration: (error) => core.rejectConfiguration(error),
    setConversationId: (id, revision, sessionId, continues) => core.adoptConversationId(id, revision, sessionId, continues),
    scheduleReconnect: () => core.scheduleReconnect(),
    noteSessionExit: (code) => core.noteSessionExit(code),
    noteIdentityConfirmed: () => core.noteIdentityConfirmed(),
    clearJsonlCache: () => history.clearJsonlCache(),
    noteTranscriptFingerprint: (head) => history.noteTranscriptFingerprint(head),
    historyId: () => history.historyId,
    copyEnd: () => copyEnd(history),
    resetTranscriptMirror: () => {
      history.mirrorHead = null
      void history.mirror?.reset()
    },
    resolveDownload: (value) => history.download.response(value),
    beginDownload: (value) => history.download.begin(value),
    appendDownloadChunk: (value) => history.download.chunk(value),
    endDownload: (value) => history.download.end(value),
    pushJsonlCache: (entries, replay) => history.pushJsonlCache(entries, replay),
    streams: history.streams,
    pushSubagentCache: (key, agentName, agentId, entries) => {
      history.cachedSubagentEntries.push(key, agentName, agentId, entries)
    },
    setCachedJsonlStatus: (status) => history.setStatus(status),
    historyAnswered: (page) => history.asks.answered(page),
    setSegmentIndex: (index) => history.setSegmentIndex(index),
    isIntentionallyDisconnected: () => core.isIntentionallyDisconnected(),
    notifyAuthenticated: () => {
      permissions.onSessionStarted()
      core.notifyAuthenticated(() => history.onSessionStarted(frame))
    },
    noteUsage: (usage) => { history.lastUsage = usage },
    noteCost: (cost) => { history.lastCost = cost },
    noteClaudePermissions: (value, id) => permissions.noteClaudePermissions(value, id),
    noteCollaboration: (value) => permissions.noteCollaboration(value),
    noteSessionEngine: (value, model) => {
      // A reconnect can replace a lost switch receipt. The old CLI's
      // session:started during startup cannot confirm or reject a switch.
      if (frame.type === 'session:created' && value) engine.reopened(value)
      engine.noteSessionEngine(value, model)
    },
    settleEngineSwitch: (ok) => engine.settleEngineSwitch(ok),
    leavesEngine: (value) => engine.leaves(value),
    givesUpPick: (value) => !!engine.sentPick?.repeated && engine.leaves(value),
    pickGoesOn: () => core.pickGoesOn(),
    notifySessionInfo: (effort, model) => engine.noteSessionInfo(effort, model, frame),
    notifyActivity: (working, hookDriven) => {
      if (hookDriven && !working) history.stopImageProgress()
      events.notifyActivity(working, hookDriven)
    },
  }
}
