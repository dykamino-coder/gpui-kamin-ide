// When a chat was last used, and who waits to hear of it. It imports no other
// module: whatever counts as use may report it without loading the sessions.
import type { PtySession } from '../types/pty'

/** The idle policies of a chat, by its id. */
export const policyListeners = new Map<string, Set<() => void>>()

export function sessionPolicyChanged(sessionId: string): void {
  const members = policyListeners.get(sessionId)
  if (members) for (const listener of members) listener()
}

/** A turn began or ended, the CLI reported in, or the last waiting message left
 *  Bridge. Idle time counts from here: counted from the message being sent, a
 *  long turn or a long wait left the chat overdue, and it was stopped the
 *  moment that work ended. */
export function sessionWasUsed(session: Pick<PtySession, 'id' | 'lastActivityAt'>): void {
  session.lastActivityAt = new Date()
  sessionPolicyChanged(session.id)
}
