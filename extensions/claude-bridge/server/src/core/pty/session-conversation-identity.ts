import { sendToClient } from './session-io'
import type { PtySession } from './types'
import { rememberSubmissionIdentity } from './submission-receipts'

interface ConversationIdentity {
  conversationId: string
  revision: number
  acknowledged: boolean
  retry?: ReturnType<typeof setTimeout>
}

const identities = new WeakMap<PtySession, ConversationIdentity>()
const nativeIdentities = new WeakMap<PtySession, string>()

/** The engine's journal id remains distinct from the public shared chat id. */
export function nativeConversationIdentity(session: PtySession): string | null {
  return nativeIdentities.get(session) ?? session.launchConfig?.resumeConversationId ?? session.cliConversationId
}

export function conversationIdentityStamp(session: PtySession) {
  const identity = identities.get(session)
  return identity ? { sessionId: session.id, conversationId: identity.conversationId, revision: identity.revision } : {}
}

function announce(session: PtySession, identity: ConversationIdentity): void {
  sendToClient(session.ws, {
    type: 'session:conversation-id',
    sessionId: session.id,
    conversationId: identity.conversationId,
    revision: identity.revision,
  })
  if (identity.retry) clearTimeout(identity.retry)
  if (!identity.acknowledged && session.state === 'running') {
    identity.retry = setTimeout(() => {
      if (identities.get(session) === identity && session.state === 'running') announce(session, identity)
    }, 1000)
    identity.retry.unref?.()
  }
}

/** The native transcript, live session and client share one versioned identity. */
export function declareConversationIdentity(
  session: PtySession,
  conversationId: string,
  recordSuccessor?: (previous: string, next: string) => void,
  successor = true,
): void {
  nativeIdentities.set(session, conversationId)
  rememberSubmissionIdentity(session, conversationId)
  conversationId = session.conversation?.id ?? conversationId
  const previous = session.cliConversationId
  if (successor && previous && previous !== conversationId) {
    ;(session.conversationAliases ??= []).push(previous)
    recordSuccessor?.(previous, conversationId)
  }
  const current = identities.get(session)
  if (current?.retry) clearTimeout(current.retry)
  const identity =
    current?.conversationId === conversationId
      ? current
      : { conversationId, revision: (current?.revision ?? 0) + 1, acknowledged: false }
  identities.set(session, identity)
  session.cliConversationId = conversationId
  identity.acknowledged = false
  announce(session, identity)
}

export function acknowledgeConversationIdentity(
  session: PtySession,
  conversationId: string,
  revision: number,
): boolean {
  const identity = identities.get(session)
  if (!identity || identity.conversationId !== conversationId || identity.revision !== revision) return false
  identity.acknowledged = true
  if (identity.retry) clearTimeout(identity.retry)
  return true
}
