// The session strip is the one list of chats. A chat opened from the chat view
// itself (a new tab, a resumed saved conversation) has no session there, and
// the strip kept highlighting the chat the user had left: it is given one.
import * as kaminide from 'kaminide'
import { bridgeMetaFor, readBridgeMeta } from './agent-session'
import type { BridgeHost } from './bridge-host'
import type { SessionPairs } from './session-pairs'

export class ChatAdoption {
  private queue: Promise<void> = Promise.resolve()
  private disposed = false
  /** The chat whose session is being created: KaminIDE may activate that
   *  session before createSession returns it. */
  private creating: string | null = null

  constructor(
    private readonly host: BridgeHost,
    private readonly pairs: SessionPairs,
    private readonly bind: (sessionId: string, tabId: string) => void,
    private readonly forget: (tabId: string) => void,
  ) {}

  /** The chat a session unknown here belongs to while it is being created. */
  creatingFor(sessionId: string): string | null {
    const tabId = this.creating
    return tabId && !this.pairs.tabs.has(sessionId) && this.host.getTabManager().getTab(tabId) ? tabId : null
  }

  /** Whoever opened the tab may still bind it in the same turn. */
  offer(tabId: string): void {
    queueMicrotask(() => {
      if (!this.disposed && !this.pairs.sessions.has(tabId)) this.enqueue(tabId)
    })
  }

  dispose(): void {
    this.disposed = true
  }

  private enqueue(tabId: string): void {
    this.queue = this.queue
      .then(() => this.adopt(tabId))
      .catch((error) => console.warn('[sessions] Could not give a chat its KaminIDE session', error))
  }

  /** Gives a tab no session owns its session in the strip: the one already
   *  showing its conversation, else a new one in its folder's project. */
  private async adopt(tabId: string): Promise<void> {
    const tm = this.host.getTabManager()
    const tab = tm.getTab(tabId)
    if (this.disposed || !tab || this.pairs.sessions.has(tabId)) return
    const conversationId = tab.conversationId ?? null
    // Prefer an existing row for this conversation. A displaced tab that
    // has moved on to another conversation gets its own row.
    let owner = conversationId
      ? kaminide.sessions.all.find((s) => readBridgeMeta(s.metadata)?.conversationId === conversationId)
      : undefined
    const previous = owner && this.pairs.tabs.get(owner.id)
    if (previous && previous !== tabId) {
      if (tm.getTab(previous)?.conversationId === conversationId) return
      this.forget(previous)
    }
    if (!owner) {
      owner = await this.createSession(tabId, tab.config.cwd)
      if (this.disposed || !tm.getTab(tabId)) return
      await kaminide.sessions.updateSession(owner.id, {
        metadata: { bridge: bridgeMetaFor(conversationId, tab.config.cwd ?? null, tab.connection.getEngine()) },
        ...(tab.sessionTitle ? { name: tab.sessionTitle } : {}),
      })
    }
    if (previous && previous !== tabId && tm.getTab(previous)) this.enqueue(previous)
    if (this.disposed || !tm.getTab(tabId)) return
    if (!this.pairs.sessions.has(tabId)) this.bind(owner.id, tabId)
    // The chat on screen is the highlighted session.
    if (tm.getActiveTabId() === tabId && kaminide.sessions.active?.id !== owner.id)
      kaminide.sessions.setActiveSession(owner.id)
  }

  private async createSession(tabId: string, cwd: string | undefined): Promise<kaminide.KaminSession> {
    const project = cwd ? kaminide.sessions.projects.find((p) => p.folderPath === cwd) : undefined
    this.creating = tabId
    try {
      return await kaminide.sessions.createSession(project ? { projectId: project.id } : {})
    } finally {
      this.creating = null
    }
  }
}
