// Only a stop that cuts a turn arms recovery. Switching engines, retrying a
// request and ordinary exits have their own rules. Keep the exact session
// instance, never a session id that another process may have already reused.
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { warnLog } from '../logging'
import type { PtySession } from '../types/pty'
import { activeAnswers } from './stream-delivery'
import { readShown, type ShownMessage } from './switch-shown'

interface Held {
  answers: Map<string, ShownMessage>
  saved: JsonlEntry[]
}
const held = new WeakMap<PtySession, Held>()

export function holdUnfinished(session: PtySession): Held {
  const cut: Held = { answers: readShown(activeAnswers(session)), saved: [] }
  held.set(session, cut)
  return cut
}

/** At process exit, after its native writer and before the last copy to
 * the shared chat and archive. Never let a failed write prevent teardown. */
export function finishUnwritten(session: PtySession, write: (answers: Held['answers']) => JsonlEntry[]): void {
  const cut = held.get(session)
  if (!cut) return
  held.delete(session)
  try {
    if (cut.answers.size) cut.saved = write(cut.answers)
  } catch (error) {
    warnLog('Could not save the unfinished answer', { sessionId: session.id, error: String(error) })
  }
}
