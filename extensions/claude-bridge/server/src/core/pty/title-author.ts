// Whose message an engine named a chat after.
//
// The Claude CLI names a chat once, from the first prompt it takes for the
// person's. A prompt that Bridge sends for the person carries the origin of a
// plugin, and the CLI does not take it. A teammate's message has no origin, so a
// chat with teammates was named after their first message to it.
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { taskNotificationContent } from '@kamin/bridge-contracts/task-notification'
import {
  isMainChatUserEntry,
  isPeerMessage,
  isServiceEnvelope,
  isSubagentRecord,
  userText,
  type TranscriptUserRow,
} from '@kamin/bridge-contracts/transcript-roles'
import type { PtySession } from '../types/pty'
import { extractTranscriptTitle, parseOscSessionTitle, type TitleSource } from './session-title'

/** Who asked last: the person or somebody else. `own`: the CLI has had a prompt
 *  it takes for the person's, so its title comes from that one. */
export type TitleAsker = 'own' | 'person' | 'other'

/** Who asked last after this record. */
export function titleAskerAfter(asker: TitleAsker | undefined, record: TranscriptUserRow): TitleAsker | undefined {
  if (asker === 'own' || record.type !== 'user') return asker
  if (isMainChatUserEntry(record)) {
    return (record.origin as { kind?: unknown } | null | undefined)?.kind === 'human' ? 'own' : 'person'
  }
  const content = record.message?.content
  const other =
    !isSubagentRecord(record) &&
    (isPeerMessage(record) || isServiceEnvelope(userText(content)) || taskNotificationContent(content) !== null)
  return other ? 'other' : asker
}

interface Naming {
  asker?: TitleAsker
  /** The engine's name that is not the chat's. */
  refused?: string
}
const namings = new WeakMap<PtySession, Naming>()

function namingOf(session: PtySession): Naming {
  let naming = namings.get(session)
  if (!naming) namings.set(session, (naming = {}))
  return naming
}

/** The title that the next record of a transcript gives the chat. `refused`: a
 *  record that an earlier reading refused. */
export function recordTitle(
  session: PtySession,
  entry: JsonlEntry,
  refused = false,
): { title: string; source: TitleSource | 'refused' } | null {
  const naming = namingOf(session)
  naming.asker = titleAskerAfter(naming.asker, entry)
  const found = extractTranscriptTitle(entry)
  if (found?.source !== 'ai') return found
  if (refused || naming.asker === 'other') {
    naming.refused = found.title
    return { title: found.title, source: 'refused' }
  }
  if (naming.refused === found.title) naming.refused = undefined
  return found
}

/** The name in a terminal title, unless it was made of somebody else's message.
 *  The CLI shows it before the record is read, and again at every later turn. */
export function terminalTitle(session: PtySession, raw: string): string | null {
  const title = parseOscSessionTitle(raw)
  const naming = namingOf(session)
  if (title && naming.asker === 'other' && title !== session.sessionTitle) naming.refused = title
  return title === naming.refused ? null : title
}
