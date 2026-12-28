// Follows who owns the CLI's input area on its screen: the composer, a panel
// of the CLI's own, or a busy line.
import type { PtySession } from '../types/pty'
import { inputActivity } from './input-activity'
import { reconcileSessionInputSurface } from './session-input-coordinator'
import type { TerminalInputScreen } from './terminal-input-screen'

interface ScreenChat {
  /** The screen was painted, whoever owns it. */
  painted(facts: TerminalInputScreen['current']): void
  /** A panel opened or closed. */
  panelChanged(): void
  /** The input area went to another owner, or came back. */
  ownerChanged(): void
  /** After both: the queue a panel holds shows (or loses) its close action. */
  refreshDialog(): void
}

/** Returns what stops following. */
export function followInputScreen(session: PtySession, screen: TerminalInputScreen, chat: ScreenChat): () => void {
  let previous = screen.current.kind
  session.arrowsNavigate = () => screen.current.kind === 'panel'
  return screen.subscribe((facts) => {
    reconcileSessionInputSurface(session, facts)
    // A repaint is no lifecycle event: publish only an ownership transition (first paint is no turn boundary).
    const changed = previous !== facts.kind
    const owned = previous === 'panel' || previous === 'busy' || facts.kind === 'panel' || facts.kind === 'busy'
    const panel = previous === 'panel' || facts.kind === 'panel'
    previous = facts.kind
    chat.painted(facts)
    if (changed && panel) chat.panelChanged()
    if (changed && owned) chat.ownerChanged()
    // A panel the CLI shows only on its screen holds the queue like a
    // reported dialog: the waiting question gets (or loses) its close action.
    if (changed && panel) chat.refreshDialog()
    inputActivity(session)
  })
}
