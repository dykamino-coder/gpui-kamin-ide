// @kamin/bridge-client — the public entry of the Bridge client core. Everything
// a shell may rely on is exported here; any deeper path is internal. The
// contract and its versioning rule are in README.md.

/** Version of this API contract. Additive changes keep it; removing or renaming
 *  an export, or changing a documented result or error, raises it. */
export const CLIENT_API_VERSION = 1

// A chat on a Bridge server, for any shell.
export { BridgeSession } from './session/bridge-session.js'
export { SessionHistory, type HistoryAnswer } from './session/session-history.js'
export { SessionConversation } from './session/session-conversation.js'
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
export type { BridgeSessionOptions, SessionRefusal, SessionState, SessionStatus } from './session/session-types.js'
export { INVALID_TOKEN_NOTICE, NOT_FOUND_NOTICE } from './session/session-gate.js'
export type { Unsubscribe } from './session/util.js'
export type { SubmissionUpdate } from '@kamin/bridge-submissions'

// Transport port: bring your own socket, or use the standard WebSocket.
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

// Host building blocks: the pieces BridgeSession composes, for hosts with their
// own session policy (the KaminIDE and browser workspace hosts).
export { SessionLink } from './transport/link.js'
export { SessionCore } from './session/core.js'
export { ConfigHandshake, type ConfigHost, type ConfigResult } from './session/config-handshake.js'
export type { CoreHost, IdentityChoice } from './session/core-host.js'
export { ReconnectSchedule } from './transport/schedule.js'
export type { LinkHost, RetryPlan } from './transport/link-host.js'
export { readFrame, describeLostFrame, LostFrames, LOST_FRAME_RESYNC_MS, type FrameOutcome } from './transport/frames.js'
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
  PING_FRAME,
  PONG_TYPE,
  SOCKET_OPEN_TIMEOUT_MS,
  STABLE_RESET_MS,
  RECONNECT_BASE_MS,
  RECONNECT_MAX_MS,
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
