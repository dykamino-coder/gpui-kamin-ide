import type { PtySession } from '../types/pty'

export interface SessionInputContext {
  ownsComposer: boolean
  steering?: boolean
}

const sessionInputGuards = new WeakMap<PtySession, (context: SessionInputContext) => boolean>()

/** The driver's latest input state, checked at every owned write, including
 * transports which do not supply a per-submission guard. */
export function setSessionInputGuard(session: PtySession, guard: (context: SessionInputContext) => boolean): void {
  sessionInputGuards.set(session, guard)
}

export function sessionInputAllowed(
  session: PtySession,
  context: SessionInputContext = { ownsComposer: false },
): boolean {
  return sessionInputGuards.get(session)?.(context) !== false
}

export function clearSessionInputGuard(session: PtySession): void {
  sessionInputGuards.delete(session)
}
