import { showReportedCompaction } from './compaction-progress'
import type { PtySession } from '../types/pty'
import type { CliModTransport } from './cli-mod-transport'
import { claudeInputGrammar } from './claude-input-grammar'
import { attachClaudeModeControl } from './claude-mode-switch'
import { publishClaudePermissions } from './claude-permissions'
import { chunkStats } from './chunk-stats'
import { SessionCliControl } from './session-cli-control'
import { TerminalInputScreen } from './terminal-input-screen'

/** Bind Claude's input and permission controls for the lifetime of this PTY. */
export function attachClaudeInputControl(session: PtySession, cliMod: CliModTransport | undefined) {
  const pty = session.pty
  const inputScreen = new TerminalInputScreen(claudeInputGrammar, chunkStats(session))
  const control = new SessionCliControl(session, cliMod, () => publishClaudePermissions(session), { inputScreen })
  attachClaudeModeControl(session, inputScreen, pty)
  if (cliMod) showReportedCompaction(session, cliMod.compaction)
  pty.onData((data) => {
    inputScreen.resize(pty.cols, pty.rows)
    inputScreen.output(data)
  })
  pty.onExit(() => {
    control.close()
    inputScreen.dispose()
  })
  return inputScreen
}
