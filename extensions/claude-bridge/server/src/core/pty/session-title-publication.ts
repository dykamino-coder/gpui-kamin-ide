import type { PtySession } from '../types/pty'
import { eventBus } from '../events/bus'
import { debugLog } from '../logging'
import { sendToClient } from './session-io'
import { acceptSessionTitle, type TitleSource } from './session-title'

/** Publish a title supplied by a submission, engine or transcript to every view. */
export function publishSessionTitle(session: PtySession, rawTitle: string, source: TitleSource = 'osc'): void {
  const title = acceptSessionTitle(session, rawTitle, source)
  if (!title) return
  debugLog('Session title detected', { sessionId: session.id, title, source })
  // Persist asynchronously: the terminal parsing path must stay synchronous.
  if (session.cliConversationId) {
    const convId = session.cliConversationId
    void (async () => {
      try {
        const { getDb } = await import('../stats/database/lifecycle')
        const { withStatsWrite } = await import('../stats/database/write-lock')
        const db = await getDb()
        await withStatsWrite(() => db.run(`UPDATE session_tokens SET title = ? WHERE session_id = ?`, [title, convId]))
      } catch {
        /* best-effort */
      }
    })()
  }
  sendToClient(session.ws, { type: 'session:title', sessionId: session.id, title })
  eventBus.emit('session:updated', {
    sessionId: session.id,
    sessionTitle: title,
    lastActivityAt: (session.lastActivityAt ?? new Date()).toISOString(),
  })
}

/** Re-send the session's current title to the attached client (e.g. on reattach or after session:created). */
export function resendSessionTitle(session: PtySession): void {
  if (!session.sessionTitle) return
  sendToClient(session.ws, { type: 'session:title', sessionId: session.id, title: session.sessionTitle })
}
