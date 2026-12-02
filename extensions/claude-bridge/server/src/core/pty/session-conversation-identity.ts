import { sendToClient } from './session-io'
import type { PtySession } from './types'

interface ConversationIdentity {
  conversationId: string
  revision: number
  acknowledged: boolean
}

const identities = new WeakMap<PtySession, ConversationIdentity>()

/** The native transcript, live session and client share one versioned identity. */
export function declareConversationIdentity(
  session: PtySession,
  conversationId: string,
  recordSuccessor?: (previous: string, next: string) => void,
): void {
  const previous = session.cliConversationId
  if (previous && previous !== conversationId) {
    ;(session.conversationAliases ??= []).push(previous)
    recordSuccessor?.(previous, conversationId)
  }
  const current = identities.get(session)
  const identity =
    current?.conversationId === conversationId
      ? current
      : { conversationId, revision: (current?.revision ?? 0) + 1, acknowledged: false }
  identities.set(session, identity)
  session.cliConversationId = conversationId
  sendToClient(session.ws, {
    type: 'session:conversation-id',
    sessionId: session.id,
    conversationId,
    revision: identity.revision,
  })
}

export function acknowledgeConversationIdentity(
  session: PtySession,
  conversationId: string,
  revision: number,
): boolean {
  const identity = identities.get(session)
  if (!identity || identity.conversationId !== conversationId || identity.revision !== revision) return false
  identity.acknowledged = true
  return true
}
