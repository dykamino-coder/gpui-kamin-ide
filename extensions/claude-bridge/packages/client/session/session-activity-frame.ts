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
  hibernation?: 'asleep' | 'waking' | 'awake'
}
