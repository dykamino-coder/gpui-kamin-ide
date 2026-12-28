// What lets a client that lost its connection resend a message safely: the list
// of accepted messages, and proof that nothing fell out of that list meanwhile.
import { randomUUID } from 'node:crypto'
import type { PtySession } from '../types/pty'
import { sendToClient } from './session-io'

const windows = new WeakMap<PtySession, string>()

/** Equal generations prove that no accepted id has been forgotten since
 * the first snapshot. A new session object always starts a new generation. */
export function receiptWindow(session: PtySession): string {
  let generation = windows.get(session)
  if (!generation) windows.set(session, (generation = randomUUID()))
  return generation
}

/** An accepted id was forgotten: messages sent before this moment are no longer proven. */
export function renewReceiptWindow(session: PtySession): void {
  windows.delete(session)
  publishReceiptWindow(session)
}

/** The current generation and, given `known`, every message the session accepted. */
export function publishReceiptWindow(session: PtySession, known?: readonly string[]): void {
  sendToClient(session.ws, {
    type: 'session:submission',
    sessionId: session.id,
    id: '',
    ...(known ? { known: [...new Set(known)] } : {}),
    receiptWindow: receiptWindow(session),
  })
}
