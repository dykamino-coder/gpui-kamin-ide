// Messages whose receipt is over for good. Only their ids stay: no draft text,
// context or attachments. A late report of one is answered with its end again.
import type { PtySession } from '../types/pty'
import { sendToClient } from './session-io'

/** `missing`: this process never had the receipt. `left`: it belongs to a
 *  conversation the chat has left, so even a finished one goes. */
export type Dismissal = 'asked' | 'missing' | 'left'

const dismissed = new WeakMap<PtySession, Map<string, Dismissal>>()

export const isDismissed = (session: PtySession, id: string): boolean => !!dismissed.get(session)?.has(id)
export const dismissedIds = (session: PtySession): string[] => [...(dismissed.get(session)?.keys() ?? [])]

export function dismiss(session: PtySession, id: string, how: Dismissal): void {
  let ids = dismissed.get(session)
  if (!ids) dismissed.set(session, (ids = new Map()))
  ids.set(id, how)
  tellDismissed(session, id)
}

/** False: nobody dismissed it. */
export function tellDismissed(session: PtySession, id: string): boolean {
  const how = dismissed.get(session)?.get(id)
  if (!how) return false
  sendToClient(session.ws, {
    type: 'session:submission',
    sessionId: session.id,
    id,
    state: 'cancelled',
    committed: true,
    cancelable: false,
    actions: [],
    ...(how === 'missing' ? { receiptMissing: true } : {}),
    ...(how === 'left' ? { left: true } : {}),
  })
  return true
}
