/** The person's Stop of the running turn. `asked`: on its way, or arrived; `lost`:
 *  its connection went, and nobody knows yet; `missed`: the agent works on without it. */
export type TurnStopState = 'asked' | 'lost' | 'missed'

/** One activity update as the host hands it to the page (session:activity). */
export interface SessionActivityUpdate {
  hookDriven: boolean
  rawTitle: string | undefined
  isWorking?: boolean
  promptReady?: boolean
  waiting?: boolean
  lastMessage?: string
  pluginsPending?: boolean
  /** The chat is back, and `isWorking` is from before: its server has not said yet. */
  unconfirmed?: true
  hibernation?: 'asleep' | 'waking' | 'awake'
  /** Whether the Claude CLI answers Bridge; null: it does again. `since` is by
   *  the client's clock. Only a tab's page gets it (host/tab-activity.ts). */
  cliLink?: { state: 'lost' | 'never'; since: number } | null
}

/** Hook notifications patch a turn. Keep only its flags for replay, never the
 * last assistant message or terminal title. One instance per connection. */
export class SessionActivity {
  private sessionId?: string
  private working?: boolean | undefined
  private ready?: boolean | undefined

  read(frame: import('./session-activity-frame.js').SessionActivityFrame): SessionActivityUpdate {
    const hookDriven = frame.hookDriven === true
    const hibernation = typeof frame.hibernation === 'string' ? frame.hibernation : undefined
    const working = typeof frame.isWorking === 'boolean' ? frame.isWorking : undefined
    const ready = typeof frame.promptReady === 'boolean' ? frame.promptReady : undefined
    if (this.sessionId !== frame.sessionId || hibernation) {
      this.sessionId = frame.sessionId
      this.working = this.ready = undefined
    }
    if (hookDriven && !hibernation && working !== undefined) {
      this.working = working
      this.ready = ready
    }
    // A waiting-only notification can replace the last frame in a reloaded
    // panel. Preserve its turn without signalling a new start or stop.
    const partial = hookDriven && !hibernation && working === undefined
    const isWorking = partial ? this.working : working
    const promptReady = partial ? ready ?? this.ready : ready
    return {
      hookDriven,
      rawTitle: typeof frame.rawTitle === 'string' ? frame.rawTitle : undefined,
      ...(isWorking !== undefined ? { isWorking } : {}),
      ...(promptReady !== undefined ? { promptReady } : {}),
      ...(typeof frame.waiting === 'boolean' ? { waiting: frame.waiting } : {}),
      ...(typeof frame.lastMessage === 'string' ? { lastMessage: frame.lastMessage } : {}),
      ...(hibernation ? { hibernation } : {}),
    }
  }
}
