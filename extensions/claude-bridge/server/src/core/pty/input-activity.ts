import type { PtySession } from '../types/pty'

const listeners = new WeakMap<PtySession, Set<() => void>>()

export function onInputActivity(session: PtySession, listener: () => void): () => void {
  let members = listeners.get(session)
  if (!members) listeners.set(session, (members = new Set()))
  members.add(listener)
  return () => {
    members.delete(listener)
    if (!members.size) listeners.delete(session)
  }
}

/** State changes wake only a pending delivery, never a session clock. */
export function inputActivity(session: PtySession): void {
  const members = listeners.get(session)
  if (members) for (const listener of members) listener()
}
