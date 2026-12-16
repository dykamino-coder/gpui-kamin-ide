import type { WindowPort } from '../session/tab-ports'
import type { ExtendedConnectionState } from '../session/tab-state'
import type { AgentEngine, AgentEngineInfo } from '../session/engine-description'
import type { PermissionState } from '../session/tab-types'
import type { JsonlBatcher } from './jsonl-batcher'
import type { SessionActivity } from '../session/session-activity'

export interface HandlerCtx {
  window: WindowPort
  tabId: string
  batcher: JsonlBatcher
  activity?: SessionActivity

  setState: (s: ExtendedConnectionState) => void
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
  /** `replay` — серверный флаг батча истории/превью (вне файла-порядка):
   *  зеркалу такой батч отдавать нельзя, курсор прыгнет на конец файла и
   *  недосланный промежуток навсегда отфильтруется как «дубль». */
  pushJsonlCache: (entries: any[], replay?: boolean) => void
  getCachedJsonl: () => any[]
  streams: import('./live-stream-cache').LiveStreamCache
  pushSubagentCache: (key: string, agentName: string, agentId: string | undefined, entries: any[]) => void
  setCachedJsonlStatus: (status: any) => void
  /** Server's authoritative compact-segment index (arrives with replayComplete).
   *  Cached so an on-demand `loadBoundaries` re-request can answer without a
   *  round-trip; cleared on compaction (the file changed). */
  setSegmentIndex: (index: { boundaries: { ts: string }[]; counts: number[] } | null) => void
  isIntentionallyDisconnected: () => boolean
  /** A console frame stamped with the server's count: the mark the views report it by. */
  markConsoleFrame?: (total: unknown) => number | undefined
  /** Fatal protocol/lifecycle failure: close the socket and reattach rather
   *  than inventing an authenticated state locally. */
  terminateSessionWithError: (error: string, awaitClosed?: boolean) => void
  /** Stop automatic retries until the user retries; `error` stays shown. */
  holdRefusal: (error: string) => void
  rejectConfiguration: (error: string) => void
  /** Background (warm-pool) tab — live streaming has no render target. */
  isRendererMuted?: () => boolean
  notifyAuthenticated: () => void
  notifyElicitationRequest: (payload: { requestId: string; toolName: string; message: string }) => void
  /** The server no longer asks this (answered in the Console or the menu, or ended). */
  settleElicitation: (requestId: string) => void
  /** The last usage snapshot (limits, context), given back to a reloaded page. */
  noteUsage: (usage: object) => void
  notifySessionTitle: (title: string) => void
  notifyConversationId: (id: string, continues?: string) => void // continues: the chat's identity it takes over
  notifySessionInfo: (effort?: string, model?: string) => void
  /** session:created's engine (absent from older servers → Claude) and model. */
  noteClaudePermissions?: (value: PermissionState['claudePermissions'], sessionId?: string) => void
  /** The server's outcome of session:delete-data. */
  settleDeletion?: (conversationId: string, ok: boolean, error?: string) => void
  noteCollaboration?: (value: PermissionState['codexCollaboration']) => void
  noteSessionEngine?: (engine: AgentEngine | undefined, model: string | undefined) => void
  /** An engine switch was reported: done, or refused (the tab's request is undone). */
  settleEngineSwitch?: (ok: boolean) => void
  /** The user's main agent arrived (agent:preferences). */
  notifyAgentPreferences?: (engine: AgentEngine) => void
  /** The server's registry of engines (agent:preferences `engines`). */
  noteEngines?: (engines: readonly AgentEngineInfo[]) => void
  notifyTreeUpdate: (tree: any[]) => void
  trackActivityForIdle: (rawTitle: string | undefined, isWorking: boolean, hookDriven: boolean) => void
  /** Реплей закрыт — снять settle-окно idle-трекера (C17). */
  noteReplayCompleteForIdle: () => void
  notifyActivity: (working: boolean, hookDriven: boolean) => void

  handleMcpCall: (msg: { requestId: string; toolName: string; input: Record<string, unknown> }) => void
  handleHookExecute: (msg: any) => void
}
