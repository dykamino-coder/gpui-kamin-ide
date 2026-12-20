import type { PtySession } from '../types/pty'
import { warnLog } from '../logging'
import { flushHookNotices, releaseHookSummary } from '../hooks/hook-notices'

/** One hook summary for an engine switch, delivered through the session that
 *  holds the chat now (the leaving one when the switch did not complete). */
export function settleSwitchNotices(chatId: string, current: PtySession): void {
  releaseHookSummary(chatId)
  try {
    flushHookNotices(current)
  } catch (error) {
    warnLog('Engine switch: hook summary could not be delivered', { sessionId: chatId, error: String(error) })
  }
}
