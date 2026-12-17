import type { TerminalInputScreen } from './terminal-input-screen'

export interface CliControlOptions {
  holdQueue?: boolean
  promptWait?: (since: number, turnEnded: boolean) => string | undefined
  steering?: { key: string; wait: () => string | undefined }
  inputScreen?: TerminalInputScreen
  programStatusApp?: string
}
