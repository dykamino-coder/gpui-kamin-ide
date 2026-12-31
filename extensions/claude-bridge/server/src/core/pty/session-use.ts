// When a chat was last used, and who waits to hear of it. It imports no other
// module: whatever counts as use may report it without loading the sessions.
export interface SessionUse {
  id: string
  createdAt: Date
  lastActivityAt: Date
  /** At least one view on the bound socket shows this console. */
  consoleVisible?: boolean
}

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
export function sessionWasUsed(session: Pick<SessionUse, 'id' | 'lastActivityAt'>): void {
  session.lastActivityAt = new Date()
  sessionPolicyChanged(session.id)
}

/** Only the bound client knows who sees this console. Start the idle clock
 * when its last reader leaves, even if the CLI printed nothing for hours. */
export function showConsole(session: SessionUse, visible: boolean): void {
  if (!!session.consoleVisible === visible) return
  session.consoleVisible = visible
  if (visible) sessionPolicyChanged(session.id)
  else sessionWasUsed(session)
}
