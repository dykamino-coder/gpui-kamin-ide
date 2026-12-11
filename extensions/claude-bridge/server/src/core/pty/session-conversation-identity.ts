import { sendToClient } from './session-io'
import type { PtySession } from '../types/pty'
import { rememberSubmissionIdentity } from './submission-receipts'
import { fileConversationTitle } from './session-title'

interface ConversationIdentity {
  conversationId: string
  revision: number
  acknowledged: boolean
  retry?: ReturnType<typeof setTimeout>
}

const identities = new WeakMap<PtySession, ConversationIdentity>()
const nativeIdentities = new WeakMap<PtySession, string>()
/** The session that last declared an identity on each client socket. An
 *  engine switch or restart hands the socket to a new session while the
 *  retired one keeps `state: 'running'` (its exit handler is suppressed, and
 *  on Windows node-pty may never report the exit at all). Its pending retry
 *  then announced the retired chat id on the socket after the replacement's. */
const socketOwners = new WeakMap<object, PtySession>()

/** Retries belong to the running session that owns its socket. */
function canAnnounce(session: PtySession): boolean {
  if (session.state !== 'running') return false
  const owner = session.ws ? socketOwners.get(session.ws) : undefined
  return owner === undefined || owner === session
}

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
  if (!identity.acknowledged && canAnnounce(session)) {
    identity.retry = setTimeout(() => {
      if (identities.get(session) === identity && canAnnounce(session)) announce(session, identity)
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
  // The chat's shared id (one conversation across engines, conversation/
  // manifest.ts) names no engine journal: the watcher of the unified log
  // declares it too, after the driver declared its native id.
  if (conversationId !== session.conversation?.id) nativeIdentities.set(session, conversationId)
  if (session.ws) socketOwners.set(session.ws, session)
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
  fileConversationTitle(session)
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
