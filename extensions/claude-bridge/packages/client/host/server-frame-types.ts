// The port a tab's server-frame dispatch runs against (HandlerCtx), and the
// protocol checks the host owns (engines, collaboration, switch timing).
import type { ExtendedConnectionState } from './connection-state.js'
import type { JsonlBatcher } from './jsonl-batcher.js'
import type { LiveStreamCache } from './live-stream-cache.js'
import type { SessionActivity } from '../session/session-activity.js'
import type { SessionUsage } from '@kamin/bridge-contracts/types'
import type { ConsoleScreen } from './tab-console.js'
import type { ConversationCostTotals } from '@kamin/bridge-contracts/conversation-cost'

/** A frame from the Bridge server, as it comes off the wire: the dispatch reads
 *  and checks each field it uses. */
export type ServerFrame = { type: string; [field: string]: any }

/** Protocol checks whose vocabularies the host owns. */
export interface FrameRules {
  isAgentEngine(value: unknown): boolean
  isCollaborationState(value: unknown): boolean
  /** The known numeric fields of an engine switch's timing, as `{ engineSwitch }`. */
  switchTimingFields(value: unknown): object
}

export interface HandlerCtx {
  window: { webContents: { send(channel: string, ...args: any[]): void } }
  tabId: string
  batcher: JsonlBatcher
  activity?: SessionActivity
  /** The host's protocol checks (the host's adapter supplies them). */
  rules?: FrameRules

  setState: (s: ExtendedConnectionState<any>) => void
  setSettingsDir: (d: string) => void
  /** Returns false when the tab keeps its stored identity (INC-2026-0070
   *  hold): the id must then not be persisted as the tab's conversation. */
  setConversationId: (id: string, revision?: number, sessionId?: string) => boolean
  scheduleReconnect: () => void
  resetReconnectAttempt: () => void
  /** Ghost-resume loop breaker: mark session:created, and on session:exit decide
   *  whether to drop the (dead) conversationId before the next resume. */
  noteSessionCreated: () => void
  noteSessionExit: () => void
  /** session:created resumed/created as requested — ends any identity hold. */
  noteIdentityConfirmed: () => void
  clearJsonlCache: () => void
  /** Frames of a transcript download; each may carry the request's transferId. */
  resolveDownload: (frame: { transferId?: unknown; content: string | null; fileName: string | null; error?: string }) => void
  /** Identity of the transcript file, so the mirror can be trusted later. */
  noteTranscriptFingerprint: (head: string) => void
  /** The file was rewritten — throw the local copy away rather than extend it. */
  resetTranscriptMirror: () => void
  beginDownload: (frame: { transferId?: unknown; total?: number }) => void
  appendDownloadChunk: (frame: { transferId?: unknown; chunk?: string; sent?: number; total?: number }) => void
  endDownload: (frame: { transferId?: unknown; fileName?: string | null }) => void
  /** `replay` — the server's flag for a history/preview batch (outside file
   *  order): the mirror must not take it, or its cursor jumps to the end of the
   *  file and the gap not yet sent is filtered as a "duplicate" forever. */
  pushJsonlCache: (entries: any[], replay?: boolean) => void
  getCachedJsonl: () => any[]
  streams: LiveStreamCache
  pushSubagentCache: (key: string, agentName: string, agentId: string | undefined, entries: any[]) => void
  setCachedJsonlStatus: (status: any) => void
  /** Server's authoritative compact-segment index (arrives with replayComplete).
   *  Cached so an on-demand `loadBoundaries` re-request can answer without a
   *  round-trip; cleared on compaction (the file changed). */
  setSegmentIndex: (index: { boundaries: { ts: string }[]; counts: number[] } | null) => void
  isIntentionallyDisconnected: () => boolean
  /** Console output: stamped with the server's count, or the whole console (`screen`). */
  consoleOutput: (data: string, total: unknown, screen?: ConsoleScreen) => void
  /** Fatal protocol/lifecycle failure: close the socket and reattach rather
   *  than inventing an authenticated state locally. */
  terminateSessionWithError: (error: string, awaitClosed?: boolean) => void
  /** Stop automatic retries until the user retries; `error` stays shown. */
  holdRefusal: (error: string) => void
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
  notifySessionInfo: (effort?: string, model?: string) => void
  /** The Claude permission modes this session offers (session:claude-permissions). */
  noteClaudePermissions?: (value: any, sessionId?: string) => void
  /** The server's outcome of session:delete-data. */
  settleDeletion?: (conversationId: string, ok: boolean, error?: string) => void
  noteCollaboration?: (value: any) => void
  /** session:created's engine (absent from older servers → Claude) and model. */
  noteSessionEngine?: (engine: any, model: string | undefined) => void
  /** An engine switch was reported: done, or refused (the tab's request is undone). */
  settleEngineSwitch?: (ok: boolean) => void
  /** The user's main agent arrived (agent:preferences). */
  notifyAgentPreferences?: (engine: any) => void
  /** The server's registry of engines (agent:preferences `engines`). */
  noteEngines?: (engines: readonly any[]) => void
  notifyTreeUpdate: (tree: any[]) => void
  trackActivityForIdle: (rawTitle: string | undefined, isWorking: boolean, hookDriven: boolean) => void
  /** The replay closed: end the idle tracker's settle window (C17). */
  noteReplayCompleteForIdle: () => void
  notifyActivity: (working: boolean, hookDriven: boolean) => void

  handleMcpCall: (msg: any) => void
  handleHookExecute: (msg: any) => void
}

/** A context with the host's protocol checks in place. */
export type ReadyHandlerCtx = HandlerCtx & { rules: FrameRules }
