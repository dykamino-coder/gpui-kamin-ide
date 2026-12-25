import type { PtySession } from '../types/pty'
import { infoLog } from '../logging'

/** The same diagnostic for every driver's permission-mode restart. */
export function modeRequiresRestart(session: PtySession, target: string, reason: string): false {
  infoLog('Permission mode requires CLI restart', { session: session.id, target, reason })
  return false
}
