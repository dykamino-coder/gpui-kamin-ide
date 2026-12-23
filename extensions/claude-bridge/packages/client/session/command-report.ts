// What a client reports about its running commands and shells (`commands:report`),
// and the command rows the views show.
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
  /** `waiting`: its permission card is open, so the server does not count the time. */
  calls: Array<{ id: string; output: string; waiting?: true }>
  shells: ShellSnapshot[]
  /** The reporting client process (one per process, not per socket): the server
   *  answers a call delivered to an earlier process as lost instead of running it again. */
  instance?: string
}
