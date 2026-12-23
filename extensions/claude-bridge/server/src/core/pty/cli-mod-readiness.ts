import type { CliModTransport } from './cli-mod-transport'
import type { ProgramStatus } from './program-status'

/** Why the CLI takes no message now. `work`: a turn, or a command without one
 *  (/compact), which a message cannot join. `interrupting`: the user's attempt to end it. */
export function bindModReadiness(
  mod: CliModTransport,
  status: () => ProgramStatus | undefined,
  work: () => 'turn' | 'command' | undefined,
  interrupting: () => string | undefined = () => undefined,
): void {
  mod.steerWait = () =>
    status() === 'blocked'
      ? 'CLI is waiting for your action.'
      : (interrupting() ?? (work() === 'command' ? WAITS_COMMAND : undefined))
  mod.promptWait = () => {
    if (status() === 'blocked') return 'CLI is waiting for your action. Open the terminal to continue.'
    const now = work()
    if (!now) return undefined
    return interrupting() ?? (now === 'turn' ? 'Waiting for the CLI to finish its current turn.' : WAITS_COMMAND)
  }
}

const WAITS_COMMAND = 'Waiting for the CLI to finish its current command.'
