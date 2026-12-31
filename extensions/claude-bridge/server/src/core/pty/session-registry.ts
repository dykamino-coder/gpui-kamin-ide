// The sessions this server runs, and the questions asked about all of them.
import type { PtySession, TreeNode } from '../types/pty'
import { pendingHandover, sessionConversationIds } from './session-conversation-owner'
import { xbasename } from './session-resume-helpers'

export const sessions = new Map<string, PtySession>()

/** Get a session by ID (for MCP routing). */
export function getSession(sessionId: string): PtySession | undefined {
  return sessions.get(sessionId)
}

export function getAllSessions(): PtySession[] {
  return [...sessions.values()]
}

/** Count active sessions for a specific user (by tokenId). */
export function countUserSessions(tokenId: string): number {
  let count = 0
  for (const s of sessions.values()) {
    if (s.tokenId === tokenId && s.state === 'running') count++
  }
  return count
}

/**
 * Find a live session for this token that already runs the given
 * conversation — the reattach target for session:resume.
 */
export function findSessionByConversation(tokenId: string, conversationId: string): PtySession | undefined {
  if (pendingHandover(tokenId, [conversationId])) return
  for (const s of sessions.values()) {
    if (s.tokenId !== tokenId || s.state !== 'running') continue
    // By its earlier ids too: a compaction changes the file, and a client that
    // restarted may still hold the id from before. Resuming that one cold
    // brought the file from before the compaction back to life.
    if (sessionConversationIds(s).includes(conversationId)) return s
  }
  return undefined
}

/** True between `destroySession()` and the finalizer. Callers use it to refuse
 *  work an exiting session must no longer accept. */
export function isSessionTearingDown(sessionId: string): boolean {
  return Boolean(sessions.get(sessionId)?.teardown)
}

/**
 * Build the session tree for a token ID (for sidebar display).
 */
export function getSessionTree(tokenId: string): TreeNode[] {
  const userSessions = [...sessions.values()].filter((s) => s.tokenId === tokenId)
  const roots = userSessions.filter((s) => !s.parentSessionId)

  function buildNode(session: PtySession): TreeNode {
    const children = session.childSessions
      .map((id) => sessions.get(id))
      .filter((s): s is PtySession => !!s)
      .map(buildNode)

    const folder = xbasename(session.cwd)
    return {
      id: session.id,
      type: session.isSubAgent ? 'agent' : 'session',
      label: session.isSubAgent ? `Agent (${folder})` : `#${session.inputCount} ${folder || 'session'}`,
      status: session.state === 'running' ? 'active' : session.state === 'exited' ? 'exited' : 'idle',
      cwd: session.cwd,
      children,
      parentId: session.parentSessionId || undefined,
      folderName: folder || undefined,
      sessionTitle: session.sessionTitle || undefined,
    }
  }

  return roots.map(buildNode)
}
