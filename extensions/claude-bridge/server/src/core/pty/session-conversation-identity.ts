import { sendToClient } from './session-io'
import type { PtySession } from '../types/pty'
import { leaveReceipts, rememberSubmissionIdentity, submissionNativeId } from './submission-receipts'
import { fileConversationTitle, leaveConversationTitle, recallConversationTitle } from './session-title'
import { publishSessionTitle } from './session-title-publication'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-conversation-identity')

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

const identities = new WeakMap<Pick<PtySession, 'id'>, ConversationIdentity>()
/** The identity of the session an engine switch replaces, until its successor
 *  declares its own. */
const predecessors = new WeakMap<PtySession, string>()

/** `next` continues the chat `previous` held (an engine switch). */
export function continueConversationIdentity(
  next: PtySession,
  previous: Pick<PtySession, 'id' | 'cliConversationId'>,
): void {
  joining.set(next, previous.id)
  const identity = identities.get(previous)
  const id = (!identity?.acknowledged && identity?.continues) || identity?.conversationId || previous.cliConversationId
  if (id) predecessors.set(next, id)
}
/** The session that last declared an identity on each client socket. An
 *  engine switch or restart hands the socket to a new session while the
 *  retired one may still be 'running' (on Windows node-pty may never
 *  report the exit at all). Its pending retry
 *  then announced the retired chat id on the socket after the replacement's. */
const socketOwners = new WeakMap<object, PtySession>()

/** Retired PTYs may never emit an exit; finalization owns retry disposal. */
export function closeConversationIdentity(session: PtySession): void {
  const identity = identities.get(session)
  if (identity?.retry) clearTimeout(identity.retry)
  identities.delete(session)
  predecessors.delete(session)
  joining.delete(session)
  switching.delete(session.id)
  if (session.ws && socketOwners.get(session.ws) === session) socketOwners.delete(session.ws)
}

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

export function conversationIdentityStamp(session: Pick<PtySession, 'id'>) {
  const identity = identities.get(session)
  return identity ? { sessionId: session.id, conversationId: identity.conversationId, revision: identity.revision } : {}
}

/** Chats whose engine switch is in flight. While it is, the chat's identity
 *  is published by the switch's outcome only: neither the leaving engine's
 *  retries nor the joining engine's declaration reach the client before the
 *  switch commits, so a rolled-back target can never become the chat. */
const switching = new Set<string>()
/** A joining engine's session, by the id of the chat session it replaces. */
const joining = new WeakMap<PtySession, string>()
const switchHeld = (session: PtySession) =>
  switching.has(session.id) || switching.has(joining.get(session) ?? session.id)

/** `chat`: its session, or the id of a chat that sleeps. */
export function holdConversationIdentity(chat: PtySession | string): { finish(target: PtySession | null): void } {
  const source = typeof chat === 'string' ? undefined : chat
  const chatId = typeof chat === 'string' ? chat : chat.id
  if (switching.has(chatId)) throw new Error('A switch is already publishing this session')
  switching.add(chatId)
  let finished = false
  return {
    /** The committed target, or null when the source keeps the chat. */
    finish(target) {
      if (finished) return
      finished = true
      switching.delete(chatId)
      const owner = target ?? source
      if (!owner) return
      if (owner.ws) socketOwners.set(owner.ws, owner)
      const identity = identities.get(owner)
      if (identity && (target || !identity.acknowledged) && canAnnounce(owner)) announce(owner, identity)
    },
  }
}

/** Only the public conversation id may leave the server, never a native journal id. */
export function switchConversationIdentity(session: PtySession) {
  const identity = identities.get(session)
  if (identity) return identityFields(identity)
  // The committed manifest may be ready before the watcher announces it.
  // Its first announcement starts at revision 1. Do not mutate the driver's
  // native journal id or consume its pending predecessor here.
  const conversationId = session.conversation?.id
  if (!conversationId) return {}
  const previous = predecessors.get(session)
  return {
    conversationId,
    revision: 1,
    ...(previous && previous !== conversationId ? { continues: previous } : {}),
  }
}

function identityFields(identity: ConversationIdentity) {
  return {
    conversationId: identity.conversationId,
    revision: identity.revision,
    ...(identity.continues ? { continues: identity.continues } : {}),
  }
}

function announce(session: PtySession, identity: ConversationIdentity): void {
  if (identity.retry) clearTimeout(identity.retry)
  if (switchHeld(session)) return
  sendToClient(session.ws, {
    type: 'session:conversation-id',
    sessionId: session.id,
    ...identityFields(identity),
  })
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
  const separate = !continues && !!previous && previous !== conversationId
  if (separate) {
    leaveReceipts(session)
    leaveConversationTitle(session)
    // By a name of the chat left, a client opens that chat, not this session.
    session.conversationAliases = []
    if (session.launchConfig?.resumeConversationId)
      session.launchConfig = { ...session.launchConfig, resumeConversationId: conversationId }
    // Before the identity: the client files the new chat under the title it shows.
    sendToClient(session.ws, { type: 'session:title', sessionId: session.id, title: '' })
  }
  session.cliConversationId = conversationId
  fileConversationTitle(session)
  identity.acknowledged = false
  announce(session, identity)
  const title = separate && recallConversationTitle(session, [conversationId])
  if (title) publishSessionTitle(session, title.title, title.source)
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
