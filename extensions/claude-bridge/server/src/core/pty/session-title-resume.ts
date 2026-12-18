// A new session of a known conversation (its CLI was killed, or the server
// restarted and the client resumes it) shows the conversation's title at once:
// in the admin list too, before a client attaches and before its transcript
// replay reaches a title record (a paged replay may never reach the first
// prompt of a long chat).
//
// Source order: the title this server last gave the conversation (in memory,
// with its rank); otherwise the title the start of its transcript gives, by
// the same first-prompt rule as the live title. A first prompt keeps rank
// `prompt`, so a later prompt (live, or replayed from the last page) does not
// rename the chat (live acceptance of the published 1.0.182: it did after a
// restart); the engine's title and a human name still replace it.
import type { PtySession } from '../types/pty'
import { publishSessionTitle } from './session-io'
import { recallConversationTitle, type TitleSource } from './session-title'
import { transcriptTitleAsync } from './session-rename'

type Publish = (session: PtySession, title: string, source: TitleSource) => void

export async function seedResumedSessionTitle(
  session: PtySession,
  conversationIds: readonly (string | null | undefined)[],
  publish?: Publish,
): Promise<void> {
  // Resolved only when a title is published (session-io is a heavy module).
  const send = (title: string, source: TitleSource) => (publish ?? publishSessionTitle)(session, title, source)
  const recalled = recallConversationTitle(session, conversationIds)
  if (recalled) return send(recalled.title, recalled.source)
  const nativeId = conversationIds.find((id): id is string => !!id)
  if (!nativeId && !session.conversation) return
  const found = await transcriptTitleAsync(session, nativeId)
  if (found && !session.sessionTitle) send(found.title, found.source)
}
