/**
 * Connection states:
 * - disconnected: no active connection
 * - connecting: WebSocket opening
 * - connected: WebSocket open, session:create sent, waiting for session:created
 * - authenticated: session:created received, sessionId stored — fully operational
 * - error: connection failed or session error
 */
export type ExtendedStatus = 'disconnected' | 'connecting' | 'connected' | 'authenticated' | 'error'

export interface ExtendedConnectionState {
  status: ExtendedStatus
  sessionId?: string | undefined
  error?: string | undefined
  resumeNotFound?: boolean | undefined
  /** Epoch ms of the scheduled reconnect + which attempt it will be. Forwarded
   *  to the renderer so the status dot can count down to it instead of showing
   *  a delay that was already stale when it was written. */
  nextRetryAt?: number | undefined
  retryAttempt?: number | undefined
  refusal?: 'session-limit' | undefined
  engineRefusal?: import('./engine-description.js').EngineRefusalKind | undefined
  transportFailure?: import('./transport-failure.js').TransportFailure | undefined
  closeCode?: number | undefined
  /** The server's input budget for this chat (session:created), kept across
   *  reconnects: the largest message it can take. */
  inputBytes?: number | undefined
}
