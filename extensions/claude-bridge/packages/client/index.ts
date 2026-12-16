// @kamin/bridge-client — the public entry of the Bridge client core. Everything
// a shell may rely on is exported here; any deeper path is internal. The
// contract and its versioning rule are in README.md.

/** Version of this API contract. Additive changes keep it; removing or renaming
 *  an export, or changing a documented result or error, raises it. */
export const CLIENT_API_VERSION = 2

// A chat on a Bridge server, for any shell.
export { BridgeSession } from './session/bridge-session.js'
export type { BridgeSessionOptions, SessionState, SessionStatus } from './session/session-types.js'
export type { Unsubscribe } from './session/util.js'
export type { SubmissionUpdate } from '@kamin/bridge-submissions'

// Transport port: bring your own socket, or use the standard WebSocket.
export {
  webSocketFactory,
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
export type { LinkHost, RetryPlan } from './transport/link-host.js'
export {
  readFrame,
  describeLostFrame,
  statedSubmissionWire,
  DegradedFrames,
  LostFrames,
  LOST_FRAME_RESYNC_MS,
  type FrameOutcome,
} from './transport/frames.js'
export {
  reconnectDelay,
  stickyRefusal,
  INVALID_TOKEN_CLOSE_CODE,
  SESSION_LIMIT_CLOSE_CODE,
  SESSION_TAKEN_CLOSE_CODE,
  SESSION_TAKEN_NOTICE,
  SESSION_ESTABLISH_TIMEOUT_MS,
  STABLE_RESET_MS,
  type ConnectionRefusal,
} from './transport/policy.js'
export { sessionStartFrame, CLIENT_STREAM_PROTOCOL, type SessionStart, type SessionStartFrame } from './session/start.js'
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
