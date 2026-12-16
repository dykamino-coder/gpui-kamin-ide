// What a refused or lost connection means for a BridgeSession: which refusals
// would only repeat (held until the shell acts) and which losses are retried.
import { INVALID_TOKEN_CLOSE_CODE, SESSION_TAKEN_CLOSE_CODE, SESSION_TAKEN_NOTICE } from '../transport/policy.js'
import type { RetryPlan } from '../transport/link-host.js'
import type { SessionRefusal, SessionState } from './session-types.js'
import { untilState, type Unsubscribe } from './util.js'

export const INVALID_TOKEN_NOTICE = 'The Bridge server refused the token. Call reauthenticate() with a valid one.'
export const NOT_FOUND_NOTICE = 'The conversation to resume was not found on the server'

/** The state while a reconnect is scheduled; the UI counts down to `nextRetryAt`. */
export function retryingState({ delay, attempt, at }: RetryPlan): SessionState {
  const error = `Reconnecting... (attempt ${attempt}, ${Math.ceil(delay / 1000)}s)`
  return { status: 'connecting', error, nextRetryAt: at, retryAttempt: attempt }
}

export class SessionGate {
  /** A refusal that would repeat: reconnecting waits for the shell. */
  held: string | null = null
  private refusal: SessionRefusal | undefined

  /** Hold `error`; the state that shows it. */
  hold(error: string, refusal: SessionRefusal): SessionState {
    this.held = error
    this.refusal = refusal
    return this.holding()!
  }
  clear(): void {
    this.held = null
    this.refusal = undefined
  }
  /** The state to show instead of a retry, or null when a retry may go. */
  holding(): SessionState | null {
    if (this.held === null) return null
    return { status: 'error', error: this.held, ...(this.refusal ? { refusal: this.refusal } : {}) }
  }
  /** Resolves when the session is confirmed; rejects on a refusal that would
   *  repeat, when `ended()` or after `timeoutMs`. */
  ready(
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
      hopeless: (state) => session.ended() || (state.status === 'error' && this.held !== null),
      reason: (state) => state.error,
    })
  }
  /** A close nobody asked for: the state to show and whether to reconnect. An
   *  invalid token is terminal: every retry would be refused the same way. */
  closed(code: number, reason: string): { state: SessionState; retry: boolean } {
    if (code === INVALID_TOKEN_CLOSE_CODE)
      return { state: { ...this.hold(INVALID_TOKEN_NOTICE, 'invalid-token'), closeCode: code }, retry: false }
    // The chat moved to another window: the retry shows the notice and waits.
    if (code === SESSION_TAKEN_CLOSE_CODE) this.hold(SESSION_TAKEN_NOTICE, 'session-taken')
    return {
      state: { status: 'disconnected', closeCode: code, error: reason ? `Connection closed (code ${code})` : undefined },
      retry: true,
    }
  }
}
