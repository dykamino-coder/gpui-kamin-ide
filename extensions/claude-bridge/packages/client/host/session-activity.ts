/** A session:activity frame (incremental: a waiting notification carries no turn boundary). */
export interface SessionActivityFrame {
  sessionId: string
  rawTitle?: string
  isWorking?: boolean
  hookDriven?: boolean
  promptReady?: boolean
  waiting?: boolean
  lastMessage?: string
  hibernation?: string
}

/** Hook notifications patch a turn. Keep only its flags for replay, never the
 * last assistant message or terminal title. One instance per connection. */
export class SessionActivity {
  private sessionId?: string
  private working?: boolean
  private ready?: boolean

  read(frame: SessionActivityFrame) {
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
