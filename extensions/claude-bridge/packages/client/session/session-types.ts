// Public shapes of BridgeSession.
import type { ServerFrame } from '../transport/frames.js'
import type { SocketFactory } from '../transport/socket.js'

export type SessionStatus = 'disconnected' | 'connecting' | 'connected' | 'authenticated' | 'error'

export interface SessionState {
  status: SessionStatus
  sessionId?: string
  /** Human-readable reason of `error`, or of the last disconnect. */
  error?: string
  closeCode?: number
  /** A scheduled reconnect: when (epoch ms) and which attempt. */
  nextRetryAt?: number
  retryAttempt?: number
}

export interface BridgeSessionOptions {
  /** Bridge server origin or /ws/session URL (http, https, ws or wss). */
  serverUrl: string
  token: string
  /** Project directory of the chat, as the server sees it. */
  cwd: string
  /** Resume this conversation instead of creating a chat. */
  conversationId?: string
  engine?: string
  model?: string
  /** Transport; default: the standard WebSocket of the runtime. */
  socket?: SocketFactory
  /** Further fields of every session start (host tool catalog, instructions). */
  start?: () => Record<string, unknown>
  /** Answer a client tool call (`mcp:call`). Without it every call is denied. */
  toolCall?: (call: ServerFrame) => Promise<unknown>
  /** Diagnostics prefix, never content. */
  label?: string
}
