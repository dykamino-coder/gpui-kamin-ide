// @kamin/bridge-client/host — the host-side pieces of a tab (KaminIDE's connection
// manager): its tool calls, questions, Commands view and conversation deletion.
// A host gives each its ports; none imports anything of an application.
// Everything the public entry exports, and what hosts compose beyond it.
export * from './index.js'
export {
  ConversationIdentity,
  MAX_RESUME_FAILURES_BEFORE_FRESH,
  RESUME_LOOP_ALIVE_MS,
  type Announcement,
  type IdentityAction,
  type IdentityReason,
  type IdentityRecord,
  type IdentityStamp,
} from './session/identity.js'
export { SessionHistory, type HistoryAnswer } from './session/session-history.js'
export { SessionConversation } from './session/session-conversation.js'
// The session machine: transport port, link, core, desk, identity and their policy values.
export {
  webSocketFactory,
  webSocketPort,
  SOCKET_CONNECTING,
  SOCKET_OPEN,
  type SessionSocket,
  type SocketFactory,
  type SocketListener,
  type WebSocketConstructor,
  type WebSocketLike,
} from './transport/socket.js'
export { sessionEndpoint } from './transport/endpoint.js'
export type { ServerFrame } from './transport/frames.js'

export { SessionLink } from './transport/link.js'
export { SessionCore } from './session/core.js'
export { admits, isStreamFrame, malformedField, HISTORY_FRAMES, STREAM_FRAMES, type AdmissionGate } from './session/admission.js'
export { SessionToolCalls } from './session/tool-calls.js'
export { SessionReceipts, SETTLED_LIMIT } from './session/receipts.js'
export { ConfigHandshake, type ConfigHost, type ConfigResult } from './session/config-handshake.js'
export type { CoreHost, IdentityChoice } from './session/core-host.js'
export { ReconnectSchedule } from './transport/schedule.js'
export type { LinkHost, RetryPlan } from './transport/link-host.js'
export {
  readFrame,
  writeFrame,
  describeLostFrame,
  statedSubmissionWire,
  DegradedFrames,
  LostFrames,
  LOST_FRAME_RESYNC_MS,
  type FrameOutcome,
} from './transport/frames.js'
export {
  reconnectDelay,
  reconnectStep,
  RECONNECT_FIRST_MS,
  RECONNECT_JITTER,
  stickyRefusal,
  INVALID_TOKEN_CLOSE_CODE,
  SESSION_LIMIT_CLOSE_CODE,
  SESSION_TAKEN_CLOSE_CODE,
  SESSION_TAKEN_NOTICE,
  SESSION_ESTABLISH_TIMEOUT_MS,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_DEAD_MS,
  HEARTBEAT_QUIET_MS,
  HEARTBEAT_ANSWER_MS,
  PING_FRAME,
  PONG_TYPE,
  SOCKET_OPEN_TIMEOUT_MS,
  STABLE_RESET_MS,
  RECONNECT_BASE_MS,
  RECONNECT_MAX_MS,
  UNREACHED_MAX_MS,
  type ConnectionRefusal,
} from './transport/policy.js'
export { sessionStartFrame, CLIENT_STREAM_PROTOCOL, type SessionStart, type SessionStartFrame } from './session/start.js'
export {
  historyStart,
  olderPageRequest,
  segmentRequest,
  historyPage,
  historyStatus,
  type HistoryCursor,
  type HistoryPage,
  type HistoryStatus,
  type SegmentIndex,
} from './session/history.js'
export {
  SubmissionDesk,
  RECONNECTING_REFUSAL,
  RETURNED_BY_ESCAPE,
  UNREADABLE_REFUSAL,
  ACTION_NOT_SENT,
  type DeskHost,
  type ReceiptFrame,
  type SubmitFrame,
  type SubmissionAction,
} from './session/desk.js'
export { SubmissionHandoff } from './session/handoff.js'
export {
  ReconnectOutbox,
  RECONNECT_HOLD_MS,
  HOLD_WARNING,
  EXPIRED_WARNING,
  CHANGED_WARNING,
  CLOSED_WARNING,
  type HeldMessage,
} from './session/outbox.js'
// Transcript rules both clients share (rows kept, streamed deltas, agent bounds, cache order).
export { AGENT_RETENTION, agentReplayFloor, compareAgentRows } from './session/agent-retention.js'
export { CHAT_STORED_ENTRY_TYPES, isChatStoredEntry } from './session/chat-stored-entries.js'
export { STREAM_STUB_TTL_MS, appendStreamingText, type StreamingTextDelta } from './session/streaming-delta.js'
export { cacheFileOrder, cacheFileOrderRanks, cachePosition, cacheReorderIfNeeded, inCacheFileOrder } from './session/jsonl-cache-order.js'

export { TabMcpCalls, RECENT_CALL_MS } from './host/mcp-calls.js'
export type { McpCall, McpCallsPort, McpEnding, McpExecutor, McpOutcome, McpResults, McpTransport } from './host/mcp-types.js'
export { LeftQuestions, type LeftQuestion, type LeftQuestionStore } from './host/left-questions.js'
export { CONNECTION_LOST, TabElicitations, type ElicitationAction, type ElicitationPort } from './host/elicitations.js'
export { TabCommands, sameData, type CommandRow, type CommandSnapshotOf, type CommandsPublisher, type LocalShells } from './host/commands.js'
export { ConversationDeletion, DELETION_TIMEOUT_MS, type DeletionResult } from './host/deletion.js'
export { McpResultOutbox, MCP_RESULT_LIMITS, utf8Length, type McpResultDiagnostic, type McpResultOptions } from './session/mcp-results.js'
// Small per-tab state both clients run.
export * from './host/session-idle-tracker.js'
export * from './host/tab-console.js'
export * from './host/terminal-drawn-relay.js'
export * from './host/frame-identity.js'
export * from './session/segment-index-cache.js'
export * from './host/reconnect-resync.js'
export * from './session/entry-key-index.js'
export * from './session/session-activity.js'
export * from './session/session-activity-frame.js'
export * from './host/connection-state.js'
export * from './host/elicitation-relay.js'
// One MCP tool call: permission, execution through the host's tools, delivery.
export * from './host/mcp-pipeline-types.js'
export * from './host/mcp-permission.js'
export * from './host/mcp-pipeline.js'
// The durable task executor and its journal (files through a JournalStore port).
export * from './host/mcp-receipts.js'
export * from './host/mcp-journal.js'
export * from './host/mcp-task-executor.js'
// A tab's transcript state: the replay window, live streams, agent transcripts and view batches.
export * from './session/chat-replay-window.js'
export * from './host/live-stream-cache.js'
export * from './host/subagent-cache.js'
export * from './host/jsonl-batcher.js'
// The dispatch of a tab's server frames.
export * from './host/server-frame-types.js'
export * from './host/server-frames.js'
export { sessionFrame } from './host/session-frames.js'
export { infoFrame } from './host/info-frames.js'
export { transcriptFrame } from './host/transcript-frames.js'
// Where transcript copies and downloads are stored (the Node storage: @kamin/bridge-client/node).
export * from './host/transcript-storage.js'
// Session ends, refused drafts, start fields and help cards of a tab.
export type { Leaving } from './host/tab-end.js'
export { closeSessionEndTransports, sessionEnds, waitForSessionClosed, type ClosingSocket } from './host/session-close.js'
export { MAX_REFUSAL_RESTORES, RefusalRestores, type CheckedDraft, type RefusalRestore } from './host/refusal-restores.js'
export { hostStartFields } from './host/session-start-fields.js'
export { SessionHelpSnapshots, type HelpCard } from './host/session-help-snapshots.js'

// HTTP operations on a Bridge server and its conversations (also in the public entry).
export { BridgeHttp, bridgeHttpBase, deadline, responseText, runtimeFetch, withSyncAuthorization, type BridgeHttpOptions, type HttpAnswer, type HttpBody, type HttpFetch, type HttpRequest, type HttpResponse } from './transport/http.js'
export { deleteConversationOnServer, HTTP_DELETION_TIMEOUT_MS, type DeletionConnection, type DeletionServer } from './session/conversation-delete.js'
export { exportTranscripts, transcriptRanges, validTranscript, TRANSCRIPTS_ROUTE, TRANSCRIPT_RANGE_BYTES, type ExportResult, type FetchRange, type Transcript, type TranscriptProgress, type TranscriptSink } from './session/transcript-export.js'

// Shared tab lifecycle and host policies for the native and standalone adapters.
export { canReplay } from './session/handoff.js'
export { SessionTab, type ExtendedConnectionState, type PermissionMode } from './host/session-tab.js'
export type { SessionTabs, TabCreation } from './host/session-tabs.js'
export { choiceUpdate, openSessionRecord, sessionChoice, sessionRecordOf, type SessionRecord } from './host/session-record.js'
export { type HookResult, type SessionTabPorts } from './host/session-tab-ports.js'
export { TabHooks } from './host/tab-hooks.js'
export { stripMcpPrefix } from './session/mcp-tool-name.js'
