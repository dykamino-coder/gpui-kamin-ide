// The last Stop of the person that reached this session, by the name its client gave it.
// A client that lost its connection right after the press asks for it when it is back.
import type { PtySession } from '../types/pty'

const arrived = new WeakMap<PtySession, string>()

export function stopArrived(session: PtySession | undefined, stopId: unknown): void {
  if (session && typeof stopId === 'string') arrived.set(session, stopId)
}

export const lastStop = (session: PtySession): string | null => arrived.get(session) ?? null
