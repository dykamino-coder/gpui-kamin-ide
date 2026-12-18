import type { RunningCommand, ShellSnapshot } from '@kamin/bridge-client/session/command-report'
export type {
  CommandReport,
  CommandSnapshot,
  RunningCommand,
  ShellSnapshot,
} from '@kamin/bridge-client/session/command-report'

/** The local view and remote command feed use the same terminal state. */
export function shellCommand(shell: ShellSnapshot, disconnected = false): RunningCommand {
  const status = shell.running
    ? disconnected
      ? 'disconnected'
      : shell.stopped
        ? 'stopping'
        : 'running'
    : shell.stopped
      ? 'stopped'
      : shell.exitCode === 0
        ? 'completed'
        : 'failed'
  const { id, tool, command, description, startedAt, finishedAt, exitCode, exitSignal } = shell
  return {
    id,
    tool,
    command,
    description,
    startedAt,
    finishedAt,
    exitCode,
    exitSignal,
    background: true,
    status,
    ...(shell.pipesOpen === true ? { pipesOpen: true } : {}),
  }
}

export function shellStatus(shell: Pick<ShellSnapshot, 'running' | 'stopped' | 'exitCode' | 'exitSignal'>): string {
  if (shell.running) return shell.stopped ? 'stopping' : 'running'
  const reason = shell.exitSignal
    ? 'signal ' + shell.exitSignal
    : shell.exitCode != null
      ? 'code ' + shell.exitCode
      : ''
  const detail = [shell.stopped && 'stopped by request', reason].filter(Boolean).join(', ')
  return detail ? 'exited (' + detail + ')' : 'exited'
}
