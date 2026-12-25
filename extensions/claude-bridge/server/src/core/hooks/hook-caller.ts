import { getAllSessions, getSession } from '../pty/session-core'
import type { PtySession } from '../types/pty'
import { CALLING_CHAT } from './proxy-rewriter'

/** The chat a hook call is for. A chat's settings file can serve more than one
 *  process (a resume in the same folder), so its URLs name no session: the
 *  credential of the process that calls does. */
export function hookCaller(named: string, token: string): PtySession | undefined {
  if (named !== CALLING_CHAT) return getSession(named)
  return token ? getAllSessions().find((session) => session.mcpToken === token) : undefined
}
