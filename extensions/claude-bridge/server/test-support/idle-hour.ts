/** One hour without activity for an open chat, without the wait: the chat's own
 *  sleep deadline is checked again and decides, as it does in a real hour. */
export async function idleForAnHour(sessionId: string): Promise<void> {
  const { getSession } = await import('../src/core/pty/session-core')
  const { sessionPolicyChanged } = await import('../src/core/pty/session-policy')
  const session = getSession(sessionId)
  if (!session) return
  session.lastActivityAt = new Date(Date.now() - 3_600_000)
  sessionPolicyChanged(sessionId)
}
