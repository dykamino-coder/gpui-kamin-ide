import { randomUUID } from 'node:crypto'

interface TabList {
  nativeSessions: ReadonlyMap<string, string>
  nativeNames?: () => ReadonlyMap<string, string>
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
  private told = ''

  /** `names`: what the program calls each of its sessions. */
  constructor(private readonly names: () => ReadonlyMap<string, string> = () => new Map()) {}

  /** The tab list names the session of each tab as the program does, and says so when it changes. */
  tell(list: TabList): { dispose(): void } {
    this.list = list
    list.nativeSessions = this.sessions
    list.nativeNames = this.names
    return { dispose: () => { this.list = undefined } }
  }

  private shownNames(): string {
    const names = this.names()
    return JSON.stringify([...this.tabs.keys()].map(session => names.get(session)))
  }

  /** The sessions changed: the pages hear of it when a chat is called otherwise now. */
  renamed(): void {
    if (this.shownNames() !== this.told) this.changed()
  }

  // Tab creation announces the tab before it is paired. Publish the final
  // bindings once, even when a group of chats is restored together.
  changed(): void {
    if (this.telling) return
    this.telling = true
    queueMicrotask(() => {
      this.telling = false
      if (!this.list) return
      this.told = this.shownNames()
      this.list.notifyTabListChanged?.()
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

  /** The pages are told of a tab while it opens: its session and name go with it.
   *  `open` can find the chat in another tab. */
  opening(sessionId: string, open: (id: string) => string): string {
    const id = randomUUID()
    this.bind(sessionId, id)
    let tabId = ''
    try {
      tabId = open(id)
    } finally {
      if (tabId !== id) this.forget(id)
    }
    return tabId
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
