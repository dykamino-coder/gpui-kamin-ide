export interface RunningCommand {
  id: string
  tool: string
  command: string
  description?: string | undefined
  background: boolean
  status: 'running' | 'stopping' | 'disconnected' | 'indeterminate' | 'completed' | 'failed' | 'stopped'
  startedAt: number
  finishedAt?: number | undefined
  exitCode?: number | null | undefined
  exitSignal?: string | undefined
  pipesOpen?: boolean
}
export interface CommandSnapshot {
  sessionId: string
  commands: RunningCommand[]
  /** False when only local shells are known (older or disconnected server). */
  serverAvailable?: boolean
  /** The session's commands could not be read this time (dashboard feed). */
  error?: string
}
export interface ShellSnapshot {
  id: string
  tool: string
  command: string
  description?: string
  startedAt: number
  finishedAt?: number
  exitCode?: number | null
  exitSignal?: string
  stopped?: boolean
  pipesOpen?: boolean
  hiddenFromCommands?: boolean
  running: boolean
  output: string
}
export interface CommandReport {
  calls: Array<{ id: string; output: string }>
  shells: ShellSnapshot[]
}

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
