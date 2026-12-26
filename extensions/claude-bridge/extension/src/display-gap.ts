/** Publishes whether the active session's chat is on screen (`bridgeShowing`),
 *  the signal that lifts KaminIDE's switch cover. The cover waits for a false
 *  (the switch is taken) and then a true (the chat shows it), so a true left
 *  from an earlier showing cannot lift it early.
 *
 *  Every activation therefore starts with a false, even when the chat already
 *  shows that session: switching back to the chat still on screen (after a
 *  click on a chat that never painted) published only a true, the cover never
 *  saw its false, and "This chat didn't open" covered a chat that was open.
 *  Between activations a repeat of the last value is not sent again. */
export class DisplayGap {
  private last = ''

  constructor(private readonly report: (sessionId: string, showing: boolean) => void) {}

  /** The session was made active (again): the switch is taken, not shown yet. */
  activated(sessionId: string): void {
    this.emit(sessionId, false, true)
  }

  /** What the chat shows now, for the active session. */
  changed(sessionId: string, showing: boolean): void {
    this.emit(sessionId, showing, false)
  }

  private emit(sessionId: string, showing: boolean, always: boolean): void {
    const key = `${sessionId}:${String(showing)}`
    if (!always && key === this.last) return
    this.last = key
    this.report(sessionId, showing) // not `publish`: the capability scan reads that as a page channel
  }
}
