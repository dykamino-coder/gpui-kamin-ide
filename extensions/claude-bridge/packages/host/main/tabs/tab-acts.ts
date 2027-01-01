// What the user does in a chat: input, settings, the message queue. An act in a
// dormant tab attaches it first.
import type { SubmissionAction } from '@kamin/bridge-submissions'
import type { AgentEngine } from '../../shared/types'
import type { ConnectionManager } from '../ws/kaminide-tab'
import { requestAccountModels } from './account-models'
import { wakeTab } from './attach'
import type { OpenTabs } from './open-tabs'

export class TabActs {
  constructor(private readonly open: OpenTabs) {}

  private connection(tabId: string): ConnectionManager | undefined {
    return this.open.byId.get(tabId)?.connection
  }

  /** The connection of a tab the user acts in. */
  private awake(tabId: string): ConnectionManager | undefined {
    wakeTab(this.open, tabId)
    return this.connection(tabId)
  }

  /** A page that shows only this chat came on screen or left it. */
  showBeside(tabId: string, shown: boolean): void {
    this.open.showBeside(tabId, shown)
  }

  /** Whether the chat has a page of its own on screen. */
  isBeside(tabId: string): boolean {
    return this.open.isBeside(tabId)
  }

  /** Whether the chat is drawn: the active one, or one with a page of its own. */
  isDrawn(tabId: string): boolean {
    return this.open.isDrawn(tabId)
  }

  /** The chat needs a response even while it is on screen (chat-notices.ts). */
  markAsking(tabId: string, asks: boolean): void {
    const tab = this.open.byId.get(tabId)
    if (!tab) return
    tab.asks = asks
    this.open.tellListChanged()
  }

  /** The user typed in the chat: a dormant tab attaches now, a live one asks
   *  the server to wake a hibernated CLI. */
  warmSession(tabId: string): void {
    if (this.open.byId.get(tabId)?.waits === 'manual') return
    if (!wakeTab(this.open, tabId)) this.connection(tabId)?.warmSession()
  }

  /** False when the tab is gone or its session could not take the input now. */
  sendInput(tabId: string, data: string): boolean {
    return this.awake(tabId)?.sendInput(data) ?? false
  }

  /** Whether what is typed in the console of this chat is for its CLI. */
  consoleTakesText(tabId: string): boolean {
    return this.connection(tabId)?.consoleTakesText() ?? true
  }

  /** Submit a user message via the server-side quiet-window Enter gate. */
  submitText(tabId: string, text: string, submissionId?: string, original?: unknown): boolean {
    return this.awake(tabId)?.submitText(text, submissionId, original) ?? false
  }

  interruptSession(tabId: string): void {
    this.connection(tabId)?.interruptSession()
  }

  dismissStop(tabId: string): void {
    this.connection(tabId)?.dismissStop()
  }

  escapeSession(tabId: string): void {
    this.connection(tabId)?.escapeSession()
  }

  submissionAction(tabId: string, id: string, action: SubmissionAction, dialogEpoch?: string): void {
    this.connection(tabId)?.submissionAction(id, action, dialogEpoch)
  }

  /** Refused drafts of this tab (all, or these ids), each handed out once. */
  claimRestores(tabId: string, ids?: readonly string[]): ReturnType<ConnectionManager['claimRestores']> {
    return this.connection(tabId)?.claimRestores(ids) ?? []
  }

  keepRestore(tabId: string, id: string, draft: Parameters<ConnectionManager['keepRestore']>[1]): void {
    this.connection(tabId)?.keepRestore(id, draft)
  }

  changeEffort(tabId: string, effort: string): boolean {
    return this.awake(tabId)?.changeEffort(effort) ?? false
  }

  changeModel(tabId: string, model: string, engine?: AgentEngine, shownTurn?: unknown): void {
    const chat = this.awake(tabId)
    const before = chat?.goesTo()?.engine
    chat?.changeModel(model, engine, shownTurn)
    // Every page writes its messages for the picked engine from now on.
    if (before !== chat?.goesTo()?.engine) this.open.tellListChanged()
  }

  sameAccount(first: string, second: string): boolean {
    const a = this.open.byId.get(first)?.config
    const b = this.open.byId.get(second)?.config
    return !!a && !!b && a.serverUrl === b.serverUrl && a.token === b.token
  }

  /** An engine's model list belongs to the account, not to a chat: a chat
   *  without a socket (dormant) asks over another open chat. With none open,
   *  opening its menu is an act in it: it attaches and asks once it is back.
   *  The sign-in state is the account's too, and asking for it opens no chat. */
  requestEngineModels(tabId: string, engine: AgentEngine, preferences: boolean): void {
    const tab = this.open.byId.get(tabId)
    if (!tab) return
    const own = tab.connection
    const refused = own.getState().status === 'error'
    if (!refused && own.requestEngineModels(engine, preferences)) return
    for (const [id, { connection }] of this.open.byId) {
      if (connection === own || !this.sameAccount(tabId, id)) continue
      if (connection.getState().status === 'connected' && connection.requestEngineModels(engine, preferences)) return
    }
    if (refused || preferences) return requestAccountModels(this.open, tab, engine, preferences)
    wakeTab(this.open, tabId)
    own.requestEngineModels(engine, preferences, true)
  }

  resize(tabId: string, cols: number, rows: number): void {
    this.connection(tabId)?.resize(cols, rows)
  }

  /** `view` draws no console any more (gone, hidden or refusing delivery). */
  forgetTerminalView(view: unknown, hidden = false): void {
    for (const { connection } of this.open.byId.values()) {
      if (hidden) connection.console.show(view, false)
      connection.terminalDrawn(view, null)
    }
  }
}
