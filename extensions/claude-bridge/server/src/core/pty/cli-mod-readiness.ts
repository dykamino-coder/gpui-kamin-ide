import type { CliModTransport } from './cli-mod-transport'
import type { ProgramStatus } from './program-status'
import { INTERRUPTED, TURN_WAIT } from './submission-cut-in'
import type { TurnInterrupt } from './turn-interrupt'

/** Why the CLI takes no message now. `work`: a turn, or a command without one
 *  (/compact), which a message cannot join. `stop`: the user's attempt to end it. */
export function bindModReadiness(
  mod: CliModTransport,
  status: () => ProgramStatus | 'side' | undefined,
  work: () => 'turn' | 'command' | 'compacting' | undefined,
  stop: Pick<TurnInterrupt, 'note' | 'justEnded'>,
): void {
  mod.steerWait = () =>
    status() === 'blocked'
      ? 'CLI is waiting for your action.'
      : (stop.note() ?? (status() === 'side' || work() === 'command' ? WAITS.command : undefined))
  mod.promptWait = () => {
    if (status() === 'blocked') return 'CLI is waiting for your action. Open the terminal to continue.'
    const now = work()
    if (!now) return undefined
    return stop.note() ?? (now === 'turn' && stop.justEnded() ? INTERRUPTED : WAITS[now])
  }
}

const WAITS = {
  turn: TURN_WAIT,
  command: 'Waiting for the CLI to finish its current command.',
  compacting:
    'The CLI is compacting the conversation; this message goes after it. An interrupt drops this compaction, and the next message starts it again.',
}
