// Lines the model gets with the next message. The MCP start report (PP-3) and
// the hook operations a client cannot run (PP-4) are told once per chat ("this is
// not available here"); a background hook adds what it found. A leaf module with no load-time work, so any hook or
// MCP module may import it; the session's end forgets its lines through the
// hook registry's clearSession.
const noted = new Map<string, Set<string>>()
const pendingLines = new Map<string, string[]>()

/** Tell the model once that something it may look for is not available in this chat (PP-3, PP-4). */
export function noteForModel(sessionId: string, line: string): void {
  const seen = noted.get(sessionId) ?? new Set<string>()
  noted.set(sessionId, seen)
  if (seen.has(line)) return
  seen.add(line)
  tellModel(sessionId, line)
}

/** Give the model this with the next message, however often it was said. */
export function tellModel(sessionId: string, line: string): void {
  pendingLines.set(sessionId, [...(pendingLines.get(sessionId) ?? []), line])
}

/** The lines the model has not been given yet, in the order they were noted. */
export function pendingModelNotes(sessionId: string): string[] {
  return pendingLines.get(sessionId) ?? []
}

/** The first `count` pending lines reached the model. */
export function acceptModelNotes(sessionId: string, count: number): void {
  pendingLines.set(sessionId, pendingModelNotes(sessionId).slice(count))
}

/** The chat ended: its lines are forgotten. */
export function forgetModelNotes(sessionId: string): void {
  noted.delete(sessionId)
  pendingLines.delete(sessionId)
}
