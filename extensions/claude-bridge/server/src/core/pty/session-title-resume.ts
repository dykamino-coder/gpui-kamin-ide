// A new session of a known conversation (its CLI was killed, or the server
// restarted and the client resumes it) shows the conversation's title at once:
// in the admin list too, before a client attaches and before its transcript
// replay reaches a title record (a paged replay may never reach the first
// prompt of a long chat).
//
// Source order: the title this server last gave the conversation (in memory,
// with its rank); otherwise the title the start of its transcript gives, by
// the same first-prompt rule as the live title, at rank `fallback`, so the
// engine's title, a human name and the replayed records all replace it.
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
  const title = await transcriptTitleAsync(session, nativeId)
  if (title && !session.sessionTitle) send(title, 'fallback')
}
