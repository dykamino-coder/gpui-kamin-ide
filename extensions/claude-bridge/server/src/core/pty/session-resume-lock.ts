import { followCompactLinks } from './compact-links'
import { startupStep } from './session-startup'
import { conversationName } from './session-wake'

/** Keep alias ownership until this resume finishes, including its failure paths. */
export async function acquireResumeLock(
  locks: Map<string, Promise<void>>,
  key: string,
  signal: AbortSignal,
): Promise<() => void> {
  while (locks.has(key)) {
    const owner = locks.get(key)!
    await startupStep(signal, 'Waiting for conversation ownership', () => owner.catch(() => {}))
  }
  signal.throwIfAborted()
  let resolveLock!: () => void
  const lock = new Promise<void>((resolve) => {
    resolveLock = resolve
  })
  locks.set(key, lock)
  return () => {
    if (locks.get(key) === lock) locks.delete(key)
    resolveLock()
  }
}

export const resumeLockKey = (tokenId: string, conversationId: string): string =>
  `${tokenId}:${followCompactLinks(conversationId)}`

/** The lock its resumes take, for a wake or an engine switch of `chat`. A chat without a name has no other client. */
export async function lockConversation(
  locks: Map<string, Promise<void>>,
  tokenId: string,
  chat: Parameters<typeof conversationName>[0],
  signal: AbortSignal,
): Promise<() => void> {
  const conversationId = conversationName(chat)
  return conversationId ? acquireResumeLock(locks, resumeLockKey(tokenId, conversationId), signal) : () => {}
}
