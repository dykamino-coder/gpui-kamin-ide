import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { PtySession, SessionConfig } from '../types/pty'
import { flushHookNotices } from '../hooks/hook-notices'
import { startMcpTaskDelivery } from './mcp-tasks'
import { handedOverAliases } from './session-conversation-owner'
import { continueConversationIdentity } from './session-conversation-identity'
import { seedResumedSessionTitle } from './session-title-resume'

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
  const aliases = handedOverAliases(session.tokenId, config)
  // Drivers have copied the catalogs and identity. Their callbacks keep the
  // original config alive; both it and the restart snapshot must release the
  // retired session (or sleeping chat) once the handoff has been consumed.
  for (const launch of [config, session.launchConfig]) {
    if (!launch) continue
    delete launch.replaces
    delete launch.carryRegistrations
  }
  session.conversationAliases = [
    ...new Set(
      [
        ...aliases,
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
  void seedResumedSessionTitle(session, [requestedResumeId, config.resumeConversationId])
}
