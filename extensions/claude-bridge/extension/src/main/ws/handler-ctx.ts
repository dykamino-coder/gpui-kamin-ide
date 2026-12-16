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
