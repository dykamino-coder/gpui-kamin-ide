import type { PtySession } from '../types/pty'
import { sendToClient } from './session-io'

export function sendDismissed(session: PtySession, id: string, receiptMissing = false): void {
  sendToClient(session.ws, {
    type: 'session:submission',
    sessionId: session.id,
    id,
    state: 'cancelled',
    committed: true,
    cancelable: false,
    actions: [],
    ...(receiptMissing ? { receiptMissing: true } : {}),
  })
}
