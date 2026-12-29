// Every open chat has a view of its own beside the usual chat panel: the Zen
// mode of KaminIDE puts them all on screen. A view is only named here; its page
// starts when the program shows it, and stays the page of that one session.
import * as kaminide from 'kaminide'
import type * as vscode from 'vscode'
import { tellChat, tellName, type OneChat } from '@kamin/bridge-host/one-chat'
import type { BridgeHost } from './bridge-host'
import type { SessionsBridge } from './sessions-bridge'

/** The program builds the same name from the id of the session. */
export const chatViewId = (sessionId: string): string => `claudeBridgeChat.${sessionId}`

interface Shown {
  view: vscode.WebviewView
  /** The tab that is drawn because of this view. */
  tabId?: string | undefined
  name?: string | undefined
}

const nameOf = (sessionId: string): string | undefined => kaminide.sessions.all.find(({ id }) => id === sessionId)?.name

export class ChatViews {
  private readonly named = new Map<string, vscode.Disposable>()
  private readonly shown = new Map<string, Shown>()
  private readonly subscription: vscode.Disposable

  constructor(
    private readonly host: BridgeHost,
    private readonly sessions: Pick<SessionsBridge, 'chatOf' | 'showBeside' | 'onBound'>,
    /** Names the view of a session for the program. */
    private readonly register: (viewId: string, sessionId: string) => vscode.Disposable,
  ) {
    this.follow()
    this.subscription = kaminide.sessions.onDidChangeSessions(() => { this.follow() })
    sessions.onBound = (sessionId) => {
      const page = this.shown.get(sessionId)
      if (!page) return
      this.draw(sessionId, page)
      tellChat(this.host, page.view.webview, this.of(sessionId))
    }
  }

  /** What the page of a session is given. */
  of(sessionId: string): OneChat {
    return { chat: () => this.sessions.chatOf(sessionId), name: () => nameOf(sessionId) }
  }

  /** The page of a session starts. */
  show(sessionId: string, view: vscode.WebviewView): vscode.Disposable {
    const page: Shown = { view, name: nameOf(sessionId) }
    this.shown.set(sessionId, page)
    this.draw(sessionId, page)
    const changes = view.onDidChangeVisibility(() => { this.draw(sessionId, page) })
    return {
      dispose: () => {
        changes.dispose()
        if (this.shown.get(sessionId) === page) this.shown.delete(sessionId)
        this.drawn(page, undefined)
      },
    }
  }

  private draw(sessionId: string, page: Shown): void {
    if (page.view.visible) this.sessions.showBeside(sessionId)
    this.drawn(page, page.view.visible ? this.sessions.chatOf(sessionId) : undefined)
  }

  private drawn(page: Shown, tabId: string | undefined): void {
    if (page.tabId === tabId) return
    const { acts } = this.host.getTabManager()
    if (page.tabId) acts.showBeside(page.tabId, false)
    page.tabId = tabId
    if (tabId) acts.showBeside(tabId, true)
  }

  /** Every open session has a view, and only those. */
  private follow(): void {
    const open = new Set(kaminide.sessions.all.filter((session) => session.open).map(({ id }) => id))
    for (const [id, view] of this.named) if (!open.has(id)) {
      this.named.delete(id)
      view.dispose()
    }
    for (const [id, page] of this.shown) {
      const name = nameOf(id)
      if (page.name === name) continue
      page.name = name
      tellName(this.host, page.view.webview, this.of(id))
    }
    for (const id of open) if (!this.named.has(id)) this.named.set(id, this.register(chatViewId(id), id))
  }

  dispose(): void {
    this.subscription.dispose()
    for (const view of this.named.values()) view.dispose()
    this.named.clear()
  }
}