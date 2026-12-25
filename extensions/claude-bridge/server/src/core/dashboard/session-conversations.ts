import type { PtySession } from '../types/pty'
import { sessionConversationIds } from '../pty/session-conversation-owner'

/** Diagnostic identity, including owners not yet named by their watcher. */
export function sessionConversationFields(session: PtySession, all: readonly PtySession[]) {
  const ids = sessionConversationIds(session)
  return {
    conversationId: ids[0] ?? null,
    duplicateSessionIds: all
      .filter(
        (other) =>
          other !== session &&
          other.tokenId === session.tokenId &&
          other.state === 'running' &&
          sessionConversationIds(other).some((id) => ids.includes(id)),
      )
      .map((other) => other.id),
  }
}
