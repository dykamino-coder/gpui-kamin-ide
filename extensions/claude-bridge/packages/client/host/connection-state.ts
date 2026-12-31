// A tab's connection state and the state its views see. F is the host's
// transport failure label (an allowlisted code, never error text).
import type { RetryPlan } from '../transport/link-host.js'
import { INVALID_TOKEN_CLOSE_CODE, stickyRefusal, type ConnectionRefusal } from '../transport/policy.js'

/**
 * Connection states:
 * - disconnected: no active connection
 * - connecting: WebSocket opening
 * - connected: WebSocket open, session:create sent, waiting for session:created
 * - authenticated: session:created received, sessionId stored — fully operational
 * - error: connection failed or session error
 */
export type ExtendedStatus = 'disconnected' | 'connecting' | 'connected' | 'authenticated' | 'error'

export interface ExtendedConnectionState<F = string> {
  status: ExtendedStatus
  sessionId?: string | undefined
  error?: string | undefined
  resumeNotFound?: boolean | undefined
  /** Epoch ms of the scheduled reconnect + which attempt it will be. Forwarded
   *  to the renderer so the status dot can count down to it instead of showing
   *  a delay that was already stale when it was written. */
  nextRetryAt?: number | undefined
  retryAttempt?: number | undefined
  refusal?: ConnectionRefusal | undefined
  engineRefusal?: import('../session/engine-description.js').EngineRefusalKind | undefined
  transportFailure?: F | undefined
  closeCode?: number | undefined
  /** The server's input budget for this chat (session:created), kept across
   *  reconnects: the largest message it can take. */
  inputBytes?: number | undefined
}

/** What the views see: connected only once the session is confirmed. */
export interface RendererConnectionState<F = string> {
  status: 'disconnected' | 'connecting' | 'connected' | 'error'
  authority: string
  authorityGeneration: number
  authoritySequence: number
  revision: number
  sessionId?: string | undefined
  error?: string | undefined
  resumeNotFound?: boolean | undefined
  nextRetryAt?: number | undefined
  retryAttempt?: number | undefined
  engineRefusal?: import('../session/engine-description.js').EngineRefusalKind | undefined
  transportFailure?: F | undefined
  refusal?: ConnectionRefusal | undefined
  closeCode?: number | undefined
  inputBytes?: number | undefined
  workspaceSyncFailed?: boolean | undefined
  workspaceSyncWait?: string | undefined
}

/** The state a tab publishes: a held identity shows as not found, a refusal
 *  sticks until the user acts, the input budget survives reconnects. */
export function nextState<F>(
  prev: ExtendedConnectionState<F>,
  state: ExtendedConnectionState<F>,
  identityHeld: boolean,
  intentional: boolean,
): ExtendedConnectionState<F> {
  if (identityHeld && state.status !== 'authenticated') state = { ...state, resumeNotFound: true }
  const refusal = stickyRefusal(prev.refusal, state, intentional)
  if (refusal !== state.refusal) state = { ...state, refusal }
  if (state.inputBytes === undefined && prev.inputBytes !== undefined) state = { ...state, inputBytes: prev.inputBytes }
  return state
}

/** The peer or the network closed the socket; a 1006 keeps the transport cause. */
export function peerClosedState<F>(code: number, reason: string, prev: ExtendedConnectionState<F>): ExtendedConnectionState<F> {
  return {
    status: 'disconnected',
    error: reason ? `Connection closed (code ${code})` : undefined,
    closeCode: code,
    engineRefusal: prev.engineRefusal,
    transportFailure: code === 1006 ? prev.transportFailure : undefined,
  }
}

/** A scheduled reconnect. The UI counts down to nextRetryAt: the text is already stale when read. */
export function retryingState<F>({ delay, attempt, at }: RetryPlan, prev: ExtendedConnectionState<F>): ExtendedConnectionState<F> {
  return {
    status: 'connecting',
    error: `Reconnecting... (attempt ${attempt}, ${Math.ceil(delay / 1000)}s)`,
    nextRetryAt: at,
    retryAttempt: attempt,
    transportFailure: prev.transportFailure,
    closeCode: prev.closeCode,
  }
}
/** Single mapper for live events and list snapshots. Keeping it pure prevents
 * status/session/retry fields from drifting between the two IPC paths. */
export function toRendererConnectionState<F>(
  state: ExtendedConnectionState<F>,
  authority: string,
  authorityGeneration: number,
  authoritySequence: number,
  revision: number,
  workspaceSyncFailed = false,
  workspaceSyncWait?: string,
): RendererConnectionState<F> {
  return {
    status: state.status === 'authenticated' ? 'connected'
      : state.status === 'connected' ? 'connecting'
      : state.status,
    authority,
    authorityGeneration,
    authoritySequence,
    revision,
    sessionId: state.sessionId,
    error: state.error,
    resumeNotFound: state.resumeNotFound,
    nextRetryAt: state.nextRetryAt,
    retryAttempt: state.retryAttempt,
    refusal: state.refusal,
    engineRefusal: state.engineRefusal,
    transportFailure: state.transportFailure,
    // Diagnostics classify a disconnect by this number when the server closed
    // without a reason text — dropping it here turned every such close into an
    // unknown cause downstream (INC-2026-0027).
    closeCode: state.closeCode,
    inputBytes: state.inputBytes,
    ...(workspaceSyncFailed ? { workspaceSyncFailed } : {}),
    ...(workspaceSyncWait ? { workspaceSyncWait } : {}),
  }
}

/** A tab whose token the server refused (close 4001). */
export const TOKEN_REFUSED = 'The Bridge server refused this token. Set a valid token in the Bridge connection settings.'

/** A close every retry would repeat: the tab says why and waits for the user's Retry. */
export function terminalClose(code: number): string | undefined {
  return code === INVALID_TOKEN_CLOSE_CODE ? TOKEN_REFUSED : undefined
}
