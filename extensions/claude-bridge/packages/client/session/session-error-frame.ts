// What a `session:error` frame means for the session that got it. The KaminIDE
// host and the SDK decide by this one reading, so a refusal cannot mean one
// thing in the IDE and another to an external client.

/** One `session:error`, classified:
 *  - `configuration`: the server refused the session's configuration and keeps
 *    the socket for a repaired retry (`fatal: false, configurationRejected: true`);
 *  - `action`: one action was refused; the session and its CLI stay (`fatal: false`);
 *  - `terminal`: the session binding ends; `retry: false` means the same start
 *    would be refused again, `awaitClosed` that the server closes the socket. */
export type SessionErrorClass =
  | { kind: 'configuration'; error: string }
  | { kind: 'action'; error: string }
  | { kind: 'terminal'; error: string; retry: boolean; awaitClosed: boolean; engineRefusal?: import('./engine-description.js').EngineRefusalKind }

export const SESSION_ERROR_FALLBACK = 'Session error'

/** Reads the fields of a received `session:error` (any decoded frame object). */
export function classifySessionError(received: object): SessionErrorClass {
  const frame = received as { error?: unknown; fatal?: unknown; configurationRejected?: unknown; retry?: unknown; awaitClosed?: unknown }
  const error = typeof frame.error === 'string' ? frame.error : SESSION_ERROR_FALLBACK
  if (frame.configurationRejected === true) return { kind: 'configuration', error }
  if (frame.fatal === false) return { kind: 'action', error }
  const reason = 'engineRefusal' in frame ? frame.engineRefusal : undefined
  const terminal = { kind: 'terminal' as const, error, retry: frame.retry !== false, awaitClosed: frame.awaitClosed === true }
  return reason === 'sign-in' || reason === 'disabled' || reason === 'limit' || reason === 'unavailable'
    ? { ...terminal, engineRefusal: reason } : terminal
}
