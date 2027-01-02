// The port a tab's server-frame dispatch runs against (HandlerCtx), and the
// protocol checks the host owns (engines, collaboration, switch timing).
import type { JsonlBatcher } from './jsonl-batcher.js'
import type { LiveStreamCache } from './live-stream-cache.js'
import type { TabActivity } from './tab-activity.js'
import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import type { PageEventTarget } from '@kamin/bridge-contracts/page-events'
import type { AgentEngine, AgentEngineInfo, SessionUsage, TabInfo } from '@kamin/bridge-contracts/types'
import type { SentRecord } from '../session/sent-record.js'
import type { ExtendedConnectionState } from '../session/tab-state.js'
import type { JsonlStatus } from '../session/transcript-model.js'
import type { ConsoleScreen } from './tab-console.js'
import type { ConversationCostTotals } from '@kamin/bridge-contracts/conversation-cost'

/** A frame from the Bridge server, by its contract. It comes off the wire: the
 *  dispatch checks a field where a newer or older server may send another. */
export type ServerFrame = ServerMessage
export type FrameOf<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>

/** Protocol checks whose vocabularies the host owns. */
export interface FrameRules {
  isAgentEngine(value: unknown): value is AgentEngine
  isCollaborationState(value: unknown): value is NonNullable<TabInfo['codexCollaboration']>
  /** The known numeric fields of an engine switch's timing, as `{ engineSwitch }`. */
  switchTimingFields(value: unknown): object
}

export interface HandlerCtx {
  window: { webContents: PageEventTarget }
  tabId: string
  batcher: JsonlBatcher
  activity?: TabActivity
  /** The host's protocol checks (the host's adapter supplies them). */
  rules?: FrameRules

  setState: (s: ExtendedConnectionState) => void
  setSettingsDir: (d: string) => void
  /** Returns false when the tab keeps its stored identity (INC-2026-0070
   *  hold): the id must then not be persisted as the tab's conversation. */
  setConversationId: (id: string, revision?: number, sessionId?: string, continues?: unknown) => boolean
  scheduleReconnect: () => void
  /** On session:exit: whether the engine keeps ending at its start, so that the
   *  chat waits for the user instead of starting it again. */
  noteSessionExit: (code?: number) => void
  /** session:created resumed/created as requested — ends any identity hold. */
  noteIdentityConfirmed: () => void
  clearJsonlCache: () => void
  /** Frames of a transcript download; each may carry the request's transferId. */
  resolveDownload: (frame: { transferId?: unknown; content: string | null; fileName: string | null; error?: string }) => void
  /** Identity of the transcript file, so the mirror can be trusted later. */
  noteTranscriptFingerprint: (head: string) => void
  /** The file was rewritten — throw the local copy away rather than extend it. */
  resetTranscriptMirror: () => void
  historyId?: () => string
  copyEnd?: () => number | undefined
  beginDownload: (frame: { transferId?: unknown; total?: number }) => void
  appendDownloadChunk: (frame: { transferId?: unknown; chunk?: string; sent?: number; total?: number }) => void
  endDownload: (frame: { transferId?: unknown; fileName?: string | null }) => void
  /** `replay` — the server's flag for a history/preview batch (outside file
   *  order): the mirror must not take it, or its cursor jumps to the end of the
   *  file and the gap not yet sent is filtered as a "duplicate" forever. */
  pushJsonlCache: (entries: SentRecord[], replay?: boolean) => void
  streams: LiveStreamCache
  pushSubagentCache: (key: string, agentName: string, agentId: string | undefined, entries: SentRecord[]) => void
  setCachedJsonlStatus: (status: JsonlStatus) => void
  /** Server's authoritative compact-segment index (arrives with replayComplete).
   *  Cached so an on-demand `loadBoundaries` re-request can answer without a
   *  round-trip; cleared on compaction (the file changed). */
  setSegmentIndex: (index: { boundaries: { ts: string }[]; counts: number[] } | null) => void
  /** A page that was asked for is here. */
  historyAnswered?: (page: { fromTs?: unknown; toTs?: unknown; beforePos?: unknown }) => void
  isIntentionallyDisconnected: () => boolean
  /** Console output: stamped with the server's count, or the whole console (`screen`). */
  consoleOutput: (data: string, total: unknown, screen?: ConsoleScreen) => void
  /** Fatal protocol/lifecycle failure: close the socket and reattach rather
   *  than inventing an authenticated state locally. */
  terminateSessionWithError: (error: string, awaitClosed?: boolean, reason?: ExtendedConnectionState['engineRefusal']) => void
  /** Stop automatic retries until the user retries; `error` stays shown. */
  holdRefusal: (error: string) => void
  noteRefusal: (error: string, retry: boolean) => void
  rejectConfiguration: (error: string) => void
  /** Background (warm-pool) tab — live streaming has no render target. */
  isRendererMuted?: () => boolean
  notifyAuthenticated: () => void
  notifyElicitationRequest: (payload: { requestId: string; toolName: string; message: string }) => boolean | void
  /** The server no longer asks this (answered in the Console or the menu, or ended). */
  settleElicitation: (requestId: string) => void
  /** After a reattach: what the server still asks; other cards of the session close. */
  reconcileOpenRequests: (open: { elicitations: string[]; mcpCalls: string[] }) => void
  /** The last usage snapshot (limits, context), given back to a reloaded page. */
  noteUsage: (usage: SessionUsage) => void
  /** The conversation's cost (session:cost), given back to a reloaded page. */
  noteCost: (cost: ConversationCostTotals) => void
  notifySessionTitle: (title: string) => void
  notifyConversationId: (id: string, continues?: string) => void // continues: the chat's identity it takes over
  notifySessionInfo: (effort?: string | null, model?: string | null) => void
  /** The Claude permission modes this session offers (session:claude-permissions). */
  noteClaudePermissions?: (value: TabInfo['claudePermissions'], sessionId?: string) => void
  /** The server's outcome of session:delete-data. */
  settleDeletion?: (conversationId: string, ok: boolean, error?: string) => void
  noteCollaboration?: (value: TabInfo['codexCollaboration']) => void
  /** session:created's engine (absent from older servers → Claude) and model. */
  noteSessionEngine?: (engine: AgentEngine | undefined, model: string | null | undefined) => void
  /** An engine switch was reported: done, or refused (the tab's request is undone). */
  settleEngineSwitch?: (ok: boolean) => void
  /** The person picked another engine than this one, and the chat has not moved to it yet. */
  leavesEngine?: (engine?: AgentEngine) => boolean
  /** The chat opened again on `engine`, and a pick already sent twice ends with it. */
  givesUpPick?: (engine?: AgentEngine) => boolean
  /** After the end of a start or of the engine: the pick goes on without it, or ends with it (false). */
  pickGoesOn?: () => boolean
  /** The user's main agent arrived (agent:preferences). */
  notifyAgentPreferences?: (engine: AgentEngine) => void
  /** The server's registry of engines (agent:preferences `engines`). */
  noteEngines?: (engines: readonly AgentEngineInfo[]) => void
  trackActivityForIdle: (rawTitle: string | undefined, isWorking: boolean, hookDriven: boolean, consoleSnapshot: boolean) => void
  /** The replay closed: end the idle tracker's settle window (C17), and settle the left cards. */
  noteReplayComplete: () => void
  /** Rows the chat has just written: the ends of its turns, the messages past its left cards. */
  noteLiveRows?: (rows: readonly SentRecord[]) => void
  /** Rows of a chat off screen: cached, and sent to no page. */
  withheldRows?: (rows: readonly SentRecord[]) => void
  notifyActivity: (working: boolean, hookDriven: boolean) => void

  handleMcpCall: (msg: FrameOf<'mcp:call'>) => void
  handleHookExecute: (msg: FrameOf<'hook:execute'>) => void
}

/** A context with the host's protocol checks in place. */
export type ReadyHandlerCtx = HandlerCtx & { rules: FrameRules }
