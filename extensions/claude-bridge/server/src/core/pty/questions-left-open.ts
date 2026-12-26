// The questions a stopping server leaves to the chat. The CLI that asked is
// stopped, so its call ends, but nobody withdrew the question: the client keeps
// the card, and the answer reaches the chat's next session as a message.
import type { PtySession } from '../types/pty'
import { INTERACTIVE_TOOLS } from './interactive-tools'

const left = new WeakSet<PtySession>()

/** Called before the CLI is stopped. True when the person still sees a question of it. */
export function leaveQuestionsOpen(session: PtySession, asked: Iterable<string>): boolean {
  left.add(session)
  return session.ws?.readyState === 1 && [...asked].some((tool) => INTERACTIVE_TOOLS.has(tool))
}

/** Whether the end of this call says nothing to the client. */
export const questionLeftOpen = (session: PtySession, tool: string): boolean =>
  left.has(session) && INTERACTIVE_TOOLS.has(tool)
