// A command the CLI ended without reporting it: its prompt is back, and no
// SessionStart followed.
import type { PtySession } from '../types/pty'
import { engineDriver } from './engine-drivers'
import { pendingTerminalCommands, refuseTerminalCommand } from './terminal-command-receipts'
import type { PendingCommand } from './terminal-command-types'
import type { ProgramStatus } from './program-status'
import { registeredTimers } from '../utils/registered-timers'
const { setTimeout } = registeredTimers('core.pty.terminal-command-prompt')

/** The prompt shows in the terminal at once; the SessionStart of the same
 *  command comes from a hook process the CLI has yet to start. */
export const REPORT_GRACE_MS = 5000

const promptBack = new WeakSet<PendingCommand>()

/** Only fresh CLI reports call this; replaying a cached status must not reject.
 *  `working`: the CLI is at work again when the grace ends. A report of the turn
 *  before the command, or a command typed after it, is not the command's end:
 *  a compaction runs for minutes. The next report is read anew. */
export function terminalCommandPromptReady(session: PtySession, state: ProgramStatus, working: () => boolean): void {
  if (state !== 'idle' && state !== 'done' && state !== 'error') return
  const sources = engineDriver(session.engine ?? 'claude').terminalCommandPromptFallback ?? []
  for (const item of pendingTerminalCommands(session)) {
    if (!sources.includes(item.source) || promptBack.has(item)) continue
    promptBack.add(item)
    // A command reported or closed meanwhile is no longer pending.
    setTimeout(() => {
      promptBack.delete(item)
      if (working()) return
      refuseTerminalCommand(
        session,
        item.source,
        'The CLI returned to its prompt without completing this command.',
        item.id,
      )
    }, REPORT_GRACE_MS).unref()
  }
}
