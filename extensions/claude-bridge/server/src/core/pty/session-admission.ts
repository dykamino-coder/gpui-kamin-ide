export class SessionAdmissionError extends Error {
  constructor(
    public readonly kind: 'global' | 'token' | 'replacing',
    limit: number,
  ) {
    super(
      kind === 'token'
        ? `Max sessions reached (${limit})`
        : kind === 'replacing'
          ? `Too many chats are changing their engine at once (${limit}); try again in a moment`
          : `Server session limit reached (${limit}); try again later`,
    )
  }
}

// Synchronous reservations cover startup awaits, not just registered PTYs.
// A release is idempotent and conversion to live happens in the same JS turn.
export class SessionAdmission {
  private pending = new Map<string, number>()
  constructor(
    private liveGlobal: () => number,
    private liveToken: (tokenId: string) => number,
    private globalLimit: number,
    private tokenLimit = 10,
    // Ends the token's sessions no client is attached to and none ever wrote
    // into; returns how many. Such sessions hold no work and no client would
    // come back for them, so they never cost a chat its admission.
    private reclaimUnattached: (tokenId: string) => number = () => 0,
    // Replacements starting at once: each runs beside its predecessor for the
    // length of a start, so this bounds the processes above the limits.
    private replacingLimit = 4,
  ) {}
  private replacing = 0
  /** A place for a starting session. `replacing`: it takes over a live session
   *  of the same chat (engine switch), which leaves once the new one is up; the
   *  chat already holds its place, so the limits on chats do not apply and only
   *  the number of such overlaps at once is bounded. */
  reserve(tokenId: string, replacing = false): () => void {
    if (replacing) {
      if (this.replacing >= this.replacingLimit) throw new SessionAdmissionError('replacing', this.replacingLimit)
      this.replacing++
      let done = false
      return () => {
        if (done) return
        done = true
        this.replacing--
      }
    }
    const total = [...this.pending.values()].reduce((sum, count) => sum + count, 0)
    const tokenPending = this.pending.get(tokenId) ?? 0
    const full = () =>
      this.liveGlobal() + total >= this.globalLimit || this.liveToken(tokenId) + tokenPending >= this.tokenLimit
    if (full()) this.reclaimUnattached(tokenId)
    if (this.liveGlobal() + total >= this.globalLimit) throw new SessionAdmissionError('global', this.globalLimit)
    if (this.liveToken(tokenId) + tokenPending >= this.tokenLimit)
      throw new SessionAdmissionError('token', this.tokenLimit)
    this.pending.set(tokenId, tokenPending + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const count = (this.pending.get(tokenId) ?? 1) - 1
      if (count) this.pending.set(tokenId, count)
      else this.pending.delete(tokenId)
    }
  }
}
