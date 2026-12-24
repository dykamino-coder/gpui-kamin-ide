import { expect, vi } from 'vitest'
import { sessionPolicyChanged } from '../src/core/pty/session-policy'
import type { PtySession } from '../src/core/types/pty'

/** The chat has been left alone for `minutes`. */
export const quietFor = (session: PtySession, minutes: number) =>
  (session.lastActivityAt = new Date(Date.now() - minutes * 60_000))

/** Nobody uses the chat for `minutes`, until `done`. A turn's last hooks may
 *  arrive after its answer and rightly start the clock again, so the time
 *  passes again after them. A chat that is still busy never gets there. */
export async function idles(session: PtySession, minutes: number, done: () => boolean): Promise<void> {
  await vi.waitFor(
    () => {
      if (!done()) {
        quietFor(session, minutes)
        sessionPolicyChanged(session.id)
      }
      expect(done()).toBe(true)
    },
    { timeout: 30_000, interval: 200 },
  )
}
