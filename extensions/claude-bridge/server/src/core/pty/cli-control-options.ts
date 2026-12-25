import type { SubmitKey } from './session-input-guard'
import type { TerminalInputScreen } from './terminal-input-screen'

export interface CliControlOptions {
  holdQueue?: boolean
  promptWait?: (since: number, turnEnded: boolean) => string | undefined
  steering?: { key: SubmitKey; wait: () => string | undefined; takeBack?: () => boolean | undefined }
  /** Asks the CLI to paint its whole screen again. */
  repaint?: () => void
  inputScreen?: TerminalInputScreen
  programStatusApp?: string
}
