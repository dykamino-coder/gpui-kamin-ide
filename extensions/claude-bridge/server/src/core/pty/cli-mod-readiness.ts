import type { CliModTransport } from './cli-mod-transport'
import type { ProgramStatus } from './program-status'

export function bindModReadiness(
  mod: CliModTransport,
  status: () => ProgramStatus | undefined,
  busy: () => boolean,
): void {
  mod.steerWait = () => (status() === 'blocked' ? 'CLI is waiting for your action.' : undefined)
  mod.promptWait = () =>
    status() === 'blocked'
      ? 'CLI is waiting for your action. Open the terminal to continue.'
      : busy()
        ? 'Waiting for the CLI to finish its current turn.'
        : undefined
}
