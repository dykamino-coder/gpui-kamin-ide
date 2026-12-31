interface TabList {
  nativeSessions: ReadonlyMap<string, string>
  notifyTabListChanged?(): void
}

/** Which Bridge tab shows which KaminIDE session, one to one. */
export class SessionPairs {
  /** The tab of a session. */
  readonly tabs = new Map<string, string>()
  /** The session of a tab. */
  readonly sessions = new Map<string, string>()
  /** The session a tab had last. The id of a closed tab is never given again. */
  readonly left = new Map<string, string>()
  private list?: TabList
  private telling = false

  /** The tab list names the session of each tab, and says so when it changes. */
  tell(list: TabList): { dispose(): void } {
    this.list = list
    list.nativeSessions = this.sessions
    return { dispose: () => { this.list = undefined } }
  }

  // Tab creation announces the tab before it is paired. Publish the final
  // bindings once, even when a group of chats is restored together.
  changed(): void {
    if (this.telling) return
    this.telling = true
    queueMicrotask(() => {
      this.telling = false
      this.list?.notifyTabListChanged?.()
    })
  }

  bind(sessionId: string, tabId: string): void {
    const previous = this.tabs.get(sessionId)
    if (previous !== undefined) this.forget(previous)
    this.forget(tabId)
    this.tabs.set(sessionId, tabId)
    this.sessions.set(tabId, sessionId)
    this.changed()
  }

  forget(tabId: string): void {
    const sessionId = this.sessions.get(tabId)
    this.sessions.delete(tabId)
    if (sessionId !== undefined) {
      this.tabs.delete(sessionId)
      this.left.set(tabId, sessionId)
    }
    this.changed()
  }
}
