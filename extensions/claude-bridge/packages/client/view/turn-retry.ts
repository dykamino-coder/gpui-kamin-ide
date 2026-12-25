// "Retry" of a turn the server's restart cut. The server writes into the turn's
// notice what the user had sent; the page offers to send it again while that is
// still the chat's last word. Nothing repeats by itself: the cut turn may
// already have run commands.
import { conversationRecordKind, type ConversationRecord } from '../session/conversation-records.js'
import type { WorkspaceDraft } from '@kamin/bridge-submissions'

export interface TurnRetry {
  /** The transcript rows of the messages the turn was answering. */
  uuids: string[]
  /** Those messages as the client sent them. */
  text: string
  /** The draft of a single message: its own text and attachments. */
  draft?: WorkspaceDraft
}

interface Row extends ConversationRecord {
  uuid?: string
  retry?: TurnRetry
}

/** What Retry of `notice` sends, or null: the turn answered something else
 *  (a line typed in the console, a finished task), or the chat has moved on. */
export function turnRetry(notice: Row, rows: readonly Row[]): TurnRetry | null {
  const retry = notice.retry
  if (!retry?.text || !notice.uuid) return null
  let passed = false
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    if (row.uuid === notice.uuid) passed = true
    else if (conversationRecordKind(row) === 'human') return passed && !!row.uuid && retry.uuids.includes(row.uuid) ? retry : null
  }
  return null
}
