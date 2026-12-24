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
  hibernation?: 'asleep' | 'waking' | 'awake'
}
