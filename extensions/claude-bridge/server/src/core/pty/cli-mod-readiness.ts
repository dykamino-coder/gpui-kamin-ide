import type { CliModTransport } from './cli-mod-transport'
import type { ProgramStatus } from './program-status'

/** Why the CLI takes no message now. `work`: a turn, or a command without one
 *  (/compact), which a message cannot join. `interrupting`: the user's attempt to end it. */
export function bindModReadiness(
  mod: CliModTransport,
  status: () => ProgramStatus | undefined,
  work: () => 'turn' | 'command' | 'compacting' | undefined,
  interrupting: () => string | undefined = () => undefined,
): void {
  mod.steerWait = () =>
    status() === 'blocked'
      ? 'CLI is waiting for your action.'
      : (interrupting() ?? (work() === 'command' ? WAITS.command : undefined))
  mod.promptWait = () => {
    if (status() === 'blocked') return 'CLI is waiting for your action. Open the terminal to continue.'
    const now = work()
    if (!now) return undefined
    return interrupting() ?? WAITS[now]
  }
}

const WAITS = {
  turn: 'Waiting for the CLI to finish its current turn.',
  command: 'Waiting for the CLI to finish its current command.',
  compacting:
    'The CLI is compacting the conversation; this message goes after it. An interrupt drops this compaction, and the next message starts it again.',
}
