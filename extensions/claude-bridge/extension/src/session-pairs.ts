/** Which Bridge tab shows which KaminIDE session, one to one. */
export class SessionPairs {
  /** The tab of a session. */
  readonly tabs = new Map<string, string>()
  /** The session of a tab. */
  readonly sessions = new Map<string, string>()

  bind(sessionId: string, tabId: string): void {
    const previous = this.tabs.get(sessionId)
    if (previous !== undefined) this.forget(previous)
    this.forget(tabId)
    this.tabs.set(sessionId, tabId)
    this.sessions.set(tabId, sessionId)
  }

  forget(tabId: string): void {
    const sessionId = this.sessions.get(tabId)
    this.sessions.delete(tabId)
    if (sessionId !== undefined) this.tabs.delete(sessionId)
  }
}
