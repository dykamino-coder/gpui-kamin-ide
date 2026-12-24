// Public shapes of BridgeSession.
import type { SocketFactory } from '../transport/socket.js'
import type { SessionStartFields } from './start.js'
import type { ToolCallHandler } from './tool-calls.js'

export type SessionStatus = 'disconnected' | 'connecting' | 'connected' | 'authenticated' | 'error'

/** Why the session waits for the shell instead of reconnecting:
 *  `invalid-token` → reauthenticate(); `session-taken` → connect() to take the
 *  chat back; `not-found`/`parked` → conversation.startNew() or retry();
 *  `rejected` → the server refused the start for good (its reason in `error`);
 *  `configuration` → the server refused this configuration and keeps the
 *  socket: fix it, then conversation.retry();
 *  `wire` → the server or this client cannot speak the other's session wire. */
export type SessionRefusal = 'invalid-token' | 'session-taken' | 'not-found' | 'parked' | 'rejected' | 'configuration' | 'wire'

interface StateDetails {
  /** Human-readable reason of `error`, or of the last disconnect. */
  error?: string | undefined
  /** Set while the session waits for the shell (see SessionRefusal). */
  refusal?: SessionRefusal
  closeCode?: number
  /** A scheduled reconnect: when (epoch ms) and which attempt. */
  nextRetryAt?: number
  retryAttempt?: number
}

/** The session's state; a confirmed session always names its server session. */
export type SessionState =
  | (StateDetails & { status: 'authenticated'; sessionId: string })
  | (StateDetails & { status: Exclude<SessionStatus, 'authenticated'>; sessionId?: undefined })

export interface BridgeSessionOptions {
  /** Bridge server origin or /ws/session URL (http, https, ws or wss). */
  serverUrl: string
  token: string
  /** Project directory of the chat, as the server sees it. */
  cwd: string
  /** Resume this conversation instead of creating a chat. */
  conversationId?: string
  engine?: string | undefined
  model?: string
  /** Transport; default: the standard WebSocket of the runtime. */
  socket?: SocketFactory
  /** Further fields of every session start (host tool catalog, instructions). */
  start?: () => SessionStartFields
  /** Answer a client tool call (`mcp:call`); without it every call is denied.
   *  A request id runs once while it runs, while its outcome waits for the
   *  server's acknowledgement, and for two minutes after the acknowledgement;
   *  an offer after that, after the server session ended, or in a new process
   *  runs again. Its signal aborts when the server withdraws it. */
  toolCall?: ToolCallHandler
  /** Diagnostics prefix, never content. */
  label?: string
  /** Liveness probe period and the silence that means the link is dead;
   *  default 10 s / 25 s (HEARTBEAT_INTERVAL_MS, HEARTBEAT_DEAD_MS). */
  heartbeat?: { intervalMs: number; deadMs: number }
}
