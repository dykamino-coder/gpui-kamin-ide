import { startupStep } from './session-startup'
import type { PtySession, SessionConfig } from '../types/pty'
import { runtimeCounter } from '../utils/runtime-counters'

type Source = Pick<
  PtySession,
  'tokenId' | 'conversation' | 'cliConversationId' | 'launchConfig' | 'conversationAliases'
>

/** All names by which a client can reopen this running conversation. */
export function sessionConversationIds(session: Source): string[] {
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

// A chat keeps its history while changing processes. The old process can
// already be gone and the new one may still have to close and reopen.
const handovers = new Map<Source, Promise<void>>()

export function pendingHandover(tokenId: string, ids: readonly string[], config?: SessionConfig) {
  for (const [source, done] of handovers) {
    // Switches name the source in replaces. A settings restart carries its
    // own session's registrations. Only the actual instance can pass.
    if (source.tokenId !== tokenId || source === config?.replaces || source === config?.carryRegistrations) continue
    if (sessionConversationIds(source).some((id) => ids.includes(id))) return done
  }
}

/** Wait only on the moving chat. A waiter can leave without releasing its owner. */
export async function waitForHandover(
  tokenId: string,
  names: string[],
  signal?: AbortSignal,
  config?: SessionConfig,
): Promise<void> {
  for (;;) {
    const done = pendingHandover(tokenId, names, config)
    if (!done) return
    await startupStep(signal, 'Waiting for conversation handover', () => done)
  }
}

/** Protect logical and native names across stop, delivery, reopen and rollback.
 * Read them from the source: the first switch gives it a shared name mid-flight. */
export async function withConversationHandover<T>(source: Source, run: () => Promise<T>): Promise<T> {
  if (handovers.has(source) || pendingHandover(source.tokenId, sessionConversationIds(source)))
    throw new Error('This conversation is already changing engines or settings')
  let release!: () => void
  handovers.set(
    source,
    new Promise<void>((resolve) => {
      release = resolve
    }),
  )
  try {
    return await run()
  } finally {
    handovers.delete(source)
    release()
  }
}

// Registration copies names before the launch drops its predecessor references.
export function handedOverAliases(tokenId: string, config: SessionConfig): string[] {
  for (const source of handovers.keys()) {
    if (source.tokenId === tokenId && (source === config.replaces || source === config.carryRegistrations))
      return sessionConversationIds(source)
  }
  return []
}

export function assertConversationAvailable(
  sessions: Iterable<PtySession>,
  tokenId: string,
  ids: readonly string[],
  replaces?: Pick<PtySession, 'id'>,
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
  config: SessionConfig = {},
  signal: AbortSignal | undefined,
  start: () => Promise<T>,
): Promise<T> {
  const names = [...new Set(ids.filter((id): id is string => !!id))]
  const keys = names.map((id) => `${tokenId}\0${id}`)
  for (;;) {
    signal?.throwIfAborted()
    if (pendingHandover(tokenId, names, config)) {
      await waitForHandover(tokenId, names, signal, config)
      continue
    }
    assertConversationAvailable(sessions(), tokenId, names, config.replaces)
    const waiting = keys.map((key) => pending.get(key)).filter((p): p is Promise<void> => !!p)
    if (!waiting.length) break
    await startupStep(signal, 'Waiting for conversation owner', () => Promise.all(waiting))
  }
  let release!: () => void
  const claim = new Promise<void>((resolve) => {
    release = resolve
  })
  for (const key of keys) pending.set(key, claim)
  try {
    return await startupStep(signal, 'Opening conversation', start)
  } finally {
    for (const key of keys) if (pending.get(key) === claim) pending.delete(key)
    release()
  }
}
