// A chat's whole console for a client that lacks it: on every new connection,
// and when one of its pages asks (it appeared, reloaded or was hidden while the
// connection stayed). The engines differ in who can repaint: a terminal CLI
// does on a size change, ChatGPT prints a log and never repaints. So the text
// itself is sent, for all of them.
import type { PtySession } from '../types/pty'
import { repaintReattachedPty } from './reconnect-repaint'
import { sendToClient } from './session-io'

/** The buffered output in place of what the client draws. Output not sent yet
 *  is left out: it follows as live output, so nothing is missing or drawn twice.
 *  The repaint corrects a screen whose beginning left the buffer. */
export function replayConsole(session: PtySession, screen: 'reconnect' | 'asked'): void {
  const text = session.outputBuffer.join('\n')
  const data = text.slice(0, Math.max(0, text.length - (session.outputDebounce?.unsent() ?? 0)))
  if (data || screen === 'asked') sendToClient(session.ws, { type: 'session:output', data, screen })
  repaintReattachedPty(session)
}
