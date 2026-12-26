// Every CLI slash command Bridge types on its own (not text the user sent) is
// named in the lifecycle journal with what caused it. Only the command name
// and the cause enter the file — never its argument (a model id, a level).
import { lifecycleLog } from '../logging/lifecycle'

export type BridgeCommandCause =
  'session:change-model' | 'session:change-effort' | 'agent-switch-model' | 'pending-effort' | 'mcp-check'

const KNOWN = ['model', 'effort', 'mcp'] as const

/** The slash command a PTY write starts with (after Ctrl+U), else null. */
export function slashCommandOf(text: string) {
  const name = /^\x15?\/([A-Za-z-]+)/.exec(text)?.[1]?.toLowerCase()
  if (!name) return null
  return KNOWN.find((known) => known === name) ?? 'other'
}

/** Writes `text` through `write` and journals it when it is a slash command. */
export function bridgeWrite(
  sessionId: string,
  text: string,
  cause: BridgeCommandCause,
  write: (text: string) => boolean,
): boolean {
  const written = write(text)
  const command = slashCommandOf(text)
  if (command) lifecycleLog('bridge_command', { sessionId, command, cause, written })
  return written
}
