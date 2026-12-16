// What a refusal or a loss shows in a BridgeSession's state. The decisions
// (what is held, what is retried) are the SessionCore's; these are its views.
import type { RetryPlan } from '../transport/link-host.js'
import { SESSION_TAKEN_NOTICE } from '../transport/policy.js'
import type { SessionRefusal, SessionState } from './session-types.js'
import { untilState, type Unsubscribe } from './util.js'

export const INVALID_TOKEN_NOTICE = 'The Bridge server refused the token. Call reauthenticate() with a valid one.'
export const NOT_FOUND_NOTICE = 'The conversation to resume was not found on the server'

/** The state while a reconnect is scheduled; the UI counts down to `nextRetryAt`. */
export function retryingState({ delay, attempt, at }: RetryPlan): SessionState {
  const error = `Reconnecting... (attempt ${attempt}, ${Math.ceil(delay / 1000)}s)`
  return { status: 'connecting', error, nextRetryAt: at, retryAttempt: attempt }
}

/** A refusal held until the shell acts, as its state. */
export function heldState(error: string, refusal: SessionRefusal, closeCode?: number): SessionState {
  return { status: 'error', error, refusal, ...(closeCode !== undefined ? { closeCode } : {}) }
}

/** Which refusal a held notice is (the core holds the text). */
export function refusalOf(error: string): SessionRefusal {
  if (error === SESSION_TAKEN_NOTICE) return 'session-taken'
  if (error === INVALID_TOKEN_NOTICE) return 'invalid-token'
  if (error === NOT_FOUND_NOTICE) return 'not-found'
  return 'rejected' // the server said a retry would be refused the same way
}

/** The state after a close nobody asked for. */
export function closedState(code: number, reason: string): SessionState {
  return { status: 'disconnected', closeCode: code, error: reason ? `Connection closed (code ${code})` : undefined }
}

/** Resolves when the session is confirmed; rejects on a held refusal, when
 *  `ended()` or after `timeoutMs`. */
export function untilReady(
  session: { current(): SessionState; onState(listener: (state: SessionState) => void): Unsubscribe; ended(): boolean },
  timeoutMs: number,
): Promise<{ sessionId: string }> {
  return untilState<SessionState, { sessionId: string }>({
    current: session.current,
    subscribe: session.onState,
    timeoutMs,
    what: 'session',
    accept: (state) => (state.status === 'authenticated' && state.sessionId ? { sessionId: state.sessionId } : undefined),
    // A refusal that would repeat, or close(): waiting longer cannot help.
    hopeless: (state) => session.ended() || (state.status === 'error' && state.refusal !== undefined),
    reason: (state) => state.error,
  })
}
