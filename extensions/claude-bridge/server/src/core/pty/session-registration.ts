import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { PtySession, SessionConfig } from '../types/pty'
import { flushHookNotices } from '../hooks/hook-notices'
import { startMcpTaskDelivery } from './mcp-tasks'
import { continueConversationIdentity } from './session-conversation-identity'
import { publishSessionTitle } from './session-io'
import { recallConversationTitle } from './session-title'

/** Registration converts the startup reservation to a live owner in one turn. */
export function registerStartingSession(
  sessions: Map<string, PtySession>,
  session: PtySession,
  config: SessionConfig,
  engine: AgentEngineId,
  requestedResumeId: string | undefined,
  resumeNotFound: boolean,
  registered: (session: PtySession) => void,
  signal?: AbortSignal,
): void {
  signal?.throwIfAborted()
  session.engine = engine
  if (config.replaces) continueConversationIdentity(session, config.replaces)
  session.conversationAliases = [
    ...new Set(
      [
        ...(session.conversationAliases ?? []),
        ...(resumeNotFound ? [] : [requestedResumeId]),
        config.resumeConversationId,
        config.conversation?.id,
      ].filter((id): id is string => !!id),
    ),
  ]
  sessions.set(session.id, session)
  registered(session)
  startMcpTaskDelivery(() => [...sessions.values()])
  flushHookNotices(session)
  const title = recallConversationTitle(session, [requestedResumeId, config.resumeConversationId])
  if (title) publishSessionTitle(session, title.title, title.source)
}
