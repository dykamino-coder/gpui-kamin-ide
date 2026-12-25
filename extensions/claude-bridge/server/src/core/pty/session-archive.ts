import { archiveConversation } from '../conversation/segment-restore'
import { warnLog } from '../logging'
import { archiveTranscriptForSession } from './transcript-archive'
import type { PtySession } from '../types/pty'

/** The last copy of the transcript when a session's engine stops. A failed copy
 *  does not hold the stop; it is logged, because the chat may not resume later. */
export async function archiveSession(session: PtySession): Promise<void> {
  try {
    if (session.conversation) await archiveConversation(session.conversation)
    else if (session.cliConversationId)
      await archiveTranscriptForSession(session.settingsDir, session.cliConversationId)
  } catch (error) {
    warnLog('Archiving the transcript failed', { sessionId: session.id, error: String(error) })
  }
}
