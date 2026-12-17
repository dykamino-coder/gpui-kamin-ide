// @kamin/bridge-client — the public entry: what a program imports to open a
// chat on a Bridge server without the IDE. Everything else (the session
// machine, its policy values, transcript rules, host pieces) is in the
// internal `@kamin/bridge-client/host`, for this repository only. The contract
// and its versioning rule are in README.md; test/public-entry.test.ts keeps
// this list exact and keeps host modules out of this entry's import graph.

/** Version of this API contract. Additive changes keep it; removing or renaming
 *  an export, or changing a documented result or error, raises it. */
export const CLIENT_API_VERSION = 4

// A chat on a Bridge server, for any shell.
export { BridgeSession } from './session/bridge-session.js'
export type { SessionHistory, HistoryAnswer } from './session/session-history.js'
export type { SessionConversation } from './session/session-conversation.js'
export type { HistoryPage, HistoryStatus, SegmentIndex } from './session/history.js'
export type { BridgeSessionOptions, SessionRefusal, SessionState, SessionStatus } from './session/session-types.js'
export { INVALID_TOKEN_NOTICE, NOT_FOUND_NOTICE } from './session/session-gate.js'
export { CLOSED_WARNING, CHANGED_WARNING, HOLD_WARNING } from './session/outbox.js'
export { RECONNECTING_REFUSAL, RETURNED_BY_ESCAPE, UNREADABLE_REFUSAL, ACTION_NOT_SENT } from './session/desk.js'
export type { ActionRefusal } from './session/receipts.js'
export type { ToolCallContext, ToolCallHandler } from './session/tool-calls.js'
export type { Unsubscribe } from './session/util.js'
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
