import type { PtySession } from '../types/pty'

/**
 * Whether a session nobody is attached to may be ended instead of kept for a
 * reattach. Only a session that carries no conversation qualifies: it was not
 * started for one (no resume, no engine-switch segment, no multi-engine
 * binding) and nobody wrote into it. A client holds the id of every
 * conversation it resumed or continued, so such a session is kept for the
 * grace window whatever its own input count (resumed, restarted, woken and
 * switched sessions all start at zero).
 */
export function isDisposableUnattached(
  session: Pick<PtySession, 'inputCount' | 'conversation' | 'launchConfig'>,
): boolean {
  if (session.inputCount) return false
  if (session.conversation) return false
  const launch = session.launchConfig
  return !launch?.resumeConversationId && !launch?.segmentStart?.resume && !launch?.conversation
}
