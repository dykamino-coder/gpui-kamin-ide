// @kamin/bridge-client — the public entry: what a program imports to open a
// chat on a Bridge server without the IDE. Everything else (the session
// machine, its policy values, transcript rules, host pieces) is in the
// internal `@kamin/bridge-client/host`, for this repository only. The contract
// and its versioning rule are in README.md; test/public-entry.test.ts keeps
// this list exact and keeps host modules out of this entry's import graph.

/** Version of this API contract. Additive changes keep it; removing or renaming
 *  an export, or changing a documented result or error, raises it. */
export const CLIENT_API_VERSION = 10

// A chat on a Bridge server, for any shell.
export { BridgeSession } from './session/bridge-session.js'
export type { SessionHistoryView, HistoryAnswer } from './session/session-history.js'
export { HISTORY_REQUEST_MS } from './session/session-history.js'
export { IDENTIFIED_WAIT_MS, type ConversationView } from './session/session-conversation.js'
export type { ContentBlock, HistoryPage, HistoryStatus, SegmentIndex, TranscriptRecord } from './session/history.js'
export { recordText, type AssistantReply, type TurnChange } from './session/replies.js'
export { SessionError, type SessionErrorCode, type WaitOptions, type WaitSignal } from './session/wait.js'
export { ASK_WAIT_MS, READY_WAIT_MS } from './session/session-waits.js'
export { SETTLED_WAIT_MS } from './session/receipts.js'
export type { BridgeSessionOptions, SessionRefusal, SessionState, SessionStatus } from './session/session-types.js'
export { INVALID_TOKEN_NOTICE, NOT_FOUND_NOTICE } from './session/session-gate.js'
export { CLOSED_WARNING, CHANGED_WARNING, HOLD_WARNING } from './session/outbox.js'
export { RECONNECTING_REFUSAL, RETURNED_BY_ESCAPE, UNREADABLE_REFUSAL, ACTION_NOT_SENT } from './session/desk.js'
export type { ActionRefusal } from './session/receipts.js'
export type { ToolCall, ToolCallContext, ToolCallHandler } from './session/tool-calls.js'
export type { SessionStartFields, StartFrameFields } from './session/start.js'
export type { Unsubscribe } from './session/util.js'
export { WIRE, type WireChannel, type WireRefusal } from './transport/wire-versions.js'
export type { SubmissionUpdate } from '@kamin/bridge-submissions'

// Transport port: bring your own socket, or use the standard WebSocket.
export {
  webSocketFactory,
  webSocketPort,
  type SessionSocket,
  type SocketFactory,
  type SocketListener,
  type WebSocketConstructor,
  type WebSocketLike,
} from './transport/socket.js'
