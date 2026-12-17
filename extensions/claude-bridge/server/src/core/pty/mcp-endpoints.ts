import type { PtySession } from '../types/pty'

// Sessions whose agent is still starting. codex connects to the Bridge MCP
// server while it creates the thread, before the session is registered.
export const startingEndpoints = new Map<string, PtySession>()
/** Answers the session's MCP endpoint until it is registered; returns the release. */
export function holdMcpEndpoint(session: PtySession): () => void {
  const id = session.mcpEndpoint?.id
  if (!id) return () => undefined
  startingEndpoints.set(id, session)
  return () => {
    if (startingEndpoints.get(id) === session) startingEndpoints.delete(id)
  }
}
