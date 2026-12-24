import type { PtySession } from '../types/pty'
import type { TerminalInputScreen } from './terminal-input-screen'
import { CommandRefusalScreen } from './command-refusal-screen'
import { driverSettles, refuseTerminalCommand } from './terminal-command-receipts'

/** A refusal belongs to the delivery that was observing this CLI notification. */
export function attachClaudeCommandReceipts(session: PtySession, screen: TerminalInputScreen): void {
  const refusal = new CommandRefusalScreen(
    screen,
    /^\s*(?:⎿\s*)?(?:Error:\s*)?Not enough messages to compact\.?\s*$/,
    (id) => refuseTerminalCommand(session, 'compact', 'Not enough messages to compact.', id),
    // Claude's renderer ends a paint at the viewport bottom, then restores
    // the input cursor. An idle-to-idle refusal need not emit another OSC.
    /(?:\x1b\[\d+;1H\x1b\[\d+;\d+H|\x1b\]7501;)/,
  )
  driverSettles(session, (command) => {
    if (command.source === 'compact') refusal.delivered(command)
  })
  session.pty.onExit(() => refusal.dispose())
}
