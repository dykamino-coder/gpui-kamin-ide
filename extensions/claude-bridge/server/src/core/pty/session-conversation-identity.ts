import { sendToClient } from './session-io'
import type { PtySession } from '../types/pty'
import { rememberSubmissionIdentity, submissionNativeId } from './submission-receipts'
import { fileConversationTitle } from './session-title'

interface ConversationIdentity {
  conversationId: string
  revision: number
  acknowledged: boolean
  /** The identity of the same chat this one takes over from (a successor
   *  journal, the chat's shared id after its first engine switch): the client
   *  replaces that history entry instead of listing the chat twice. */
  continues?: string
  retry?: ReturnType<typeof setTimeout>
}

const identities = new WeakMap<PtySession, ConversationIdentity>()
/** The identity of the session an engine switch replaces, until its successor
 *  declares its own. */
const predecessors = new WeakMap<PtySession, string>()

/** `next` continues the chat `previous` held (an engine switch). */
export function continueConversationIdentity(next: PtySession, previous: PtySession): void {
  const id = identities.get(previous)?.conversationId ?? previous.cliConversationId
  if (id) predecessors.set(next, id)
}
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
  return submissionNativeId(session) ?? session.cliConversationId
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
    ...(identity.continues ? { continues: identity.continues } : {}),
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
  if (session.ws) socketOwners.set(session.ws, session)
  if (conversationId !== session.conversation?.id) rememberSubmissionIdentity(session, conversationId)
  conversationId = session.conversation?.id ?? conversationId
  const previous = session.cliConversationId
  let continues: string | undefined
  if (successor && previous && previous !== conversationId) {
    ;(session.conversationAliases ??= []).push(previous)
    recordSuccessor?.(previous, conversationId)
    continues = previous
  }
  // The switched-away session's identity is the one the client lists.
  const replaced = predecessors.get(session)
  predecessors.delete(session)
  if (replaced && replaced !== conversationId) continues = replaced
  const current = identities.get(session)
  if (current?.retry) clearTimeout(current.retry)
  const identity =
    current?.conversationId === conversationId
      ? current
      : {
          conversationId,
          revision: (current?.revision ?? 0) + 1,
          acknowledged: false,
          ...(continues ? { continues } : {}),
        }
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
