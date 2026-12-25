import type { PtySession } from '../types/pty'
import type { CliControlOptions } from './cli-control-options'
import type { ProgramStatus } from './program-status'

/** A driver's key that submits at once, or what to press by the time the text stands in the composer. */
export type SubmitKey = string | (() => string)

export interface SessionInputContext {
  ownsComposer: boolean
  submitKey?: SubmitKey
}

const sessionInputGuards = new WeakMap<PtySession, (context: SessionInputContext) => boolean>()

/** The driver's latest input state, checked at every owned write, including
 * transports which do not supply a per-submission guard. */
export function setSessionInputGuard(session: PtySession, guard: (context: SessionInputContext) => boolean): void {
  sessionInputGuards.set(session, guard)
}

/** A native submit key uses steering admission rather than next-turn readiness. */
export function bindSessionInputReadiness(
  session: PtySession,
  options: CliControlOptions,
  status: () => ProgramStatus | undefined,
): void {
  setSessionInputGuard(session, ({ ownsComposer, submitKey }) => {
    const state = status()
    if (state === 'blocked') return false
    if (ownsComposer) return true
    return submitKey
      ? !!options.steering && !options.steering.wait()
      : !options.promptWait?.(0, state === 'done' || state === 'error')
  })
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
