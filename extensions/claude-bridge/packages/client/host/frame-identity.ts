/** Diagnose incompatible/unbound stream frames without logging their payload,
 * tokens or session identifiers. Bound noise to one warning per type/reason. */
export class FrameIdentity {
  private sessionId?: string | undefined
  private readonly warned = new Set<string>()

  accept(frame: { type: string; sessionId?: string }, state: { status: string; sessionId?: string | undefined }): boolean {
    if (this.sessionId !== state.sessionId) {
      this.sessionId = state.sessionId
      this.warned.clear()
    }
    const reason = state.status !== 'authenticated' ? 'unauthenticated'
      : !frame.sessionId ? 'missing sessionId'
        : frame.sessionId !== state.sessionId ? 'sessionId mismatch' : undefined
    if (!reason) return true
    const key = `${frame.type}: ${reason}`
    if (!this.warned.has(key)) {
      this.warned.add(key)
      console.warn(`[Bridge protocol] Dropped ${key}; check client/server compatibility`)
    }
    return false
  }
}
