/** Bridge's delivery connection to the Claude CLI is down: `lost` (it stopped
 *  answering) or `never` (it has not connected since its start). */
export interface CliLinkFrame {
  state: 'lost' | 'never'
  silentMs: number
}

/** Session activity is incremental. A waiting notification carries no turn boundary. */
export interface SessionActivityFrame {
  type: 'session:activity'
  sessionId: string
  rawTitle?: string
  isWorking?: boolean
  hookDriven?: boolean
  promptReady?: boolean
  waiting?: boolean
  lastMessage?: string
  /** The CLI's text of a Notification hook (a waiting prompt). */
  notificationMessage?: string
  /** The CLI mod is loaded and drives delivery. */
  cliMod?: boolean
  /** Sent on a change: null when the connection is back. */
  cliLink?: CliLinkFrame | null
  pluginsPending?: boolean
  hibernation?: 'asleep' | 'waking' | 'awake'
}
