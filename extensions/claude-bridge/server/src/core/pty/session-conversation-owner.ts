import type { PtySession } from '../types/pty'
import { runtimeCounter } from '../utils/runtime-counters'

/** All names by which a client can reopen this running conversation. */
export function sessionConversationIds(session: PtySession): string[] {
  return [
    session.conversation?.id,
    session.cliConversationId,
    session.launchConfig?.resumeConversationId,
    ...(session.conversationAliases ?? []),
  ].filter((id): id is string => !!id)
}

export class ConversationAlreadyOwnedError extends Error {
  constructor(readonly session: PtySession) {
    super('This conversation already has a running session')
  }
}

const pending = new Map<string, Promise<void>>()
runtimeCounter('sessions.conversationClaims', () => new Set(pending.values()).size)

export function assertConversationAvailable(
  sessions: Iterable<PtySession>,
  tokenId: string,
  ids: readonly string[],
  replaces?: PtySession,
): void {
  for (const session of sessions) {
    if (session.tokenId !== tokenId || session.state !== 'running' || session === replaces) continue
    if (sessionConversationIds(session).some((id) => ids.includes(id))) throw new ConversationAlreadyOwnedError(session)
  }
}

/** Claim every resolved alias together, before preparing or launching an engine.
 * Waiters retry the live lookup after registration; failure frees the claim.
 * There is no timer which could admit a second writer during a slow launch. */
export async function withConversationOwner<T>(
  sessions: () => Iterable<PtySession>,
  tokenId: string,
  ids: readonly (string | undefined)[],
  replaces: PtySession | undefined,
  signal: AbortSignal | undefined,
  start: () => Promise<T>,
): Promise<T> {
  const names = [...new Set(ids.filter((id): id is string => !!id))]
  const keys = names.map((id) => `${tokenId}\0${id}`)
  for (;;) {
    signal?.throwIfAborted()
    assertConversationAvailable(sessions(), tokenId, names, replaces)
    const waiting = keys.map((key) => pending.get(key)).filter((p): p is Promise<void> => !!p)
    if (!waiting.length) break
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        signal?.removeEventListener('abort', abort)
        reject(signal!.reason)
      }
      signal?.addEventListener('abort', abort, { once: true })
      void Promise.all(waiting)
        .then(() => resolve())
        .finally(() => signal?.removeEventListener('abort', abort))
      if (signal?.aborted) abort()
    })
  }
  let release!: () => void
  const claim = new Promise<void>((resolve) => {
    release = resolve
  })
  for (const key of keys) pending.set(key, claim)
  try {
    return await start()
  } finally {
    for (const key of keys) if (pending.get(key) === claim) pending.delete(key)
    release()
  }
}
