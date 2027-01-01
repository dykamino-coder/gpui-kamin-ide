import type { InputSurface } from './terminal-input-screen'

/** `rewind`: only a driver that declares it settles it (driverSettles). */
export type SessionStartSource = 'resume' | 'clear' | 'compact' | 'rewind'
export type TerminalCommandOutcome =
  { committed: true } | { rejected: true; warning: string } | { state: 'uncertain'; warning: string }

export interface PendingCommand {
  id: string
  text: string
  source: SessionStartSource
  /** Conversation the command asked for; undefined accepts any (picker, search). */
  target?: string
  createdAt: number
  deliveredAt: number
  /** Immutable input owner immediately before this request's native Enter. */
  inputBoundary?: InputSurface
  /** Text may be sent already; only the conversation's history can confirm the command. */
  awaitingHistory?: boolean
  /** Owning queue stores and publishes the final receipt, including replay. */
  onSettled?: (outcome: TerminalCommandOutcome) => void
  onProgress?: (warning: string) => void
  /** The command left the pending list, whatever its outcome (a watcher's disarm). */
  onEnd?: () => void
  outcome?: TerminalCommandOutcome
}
