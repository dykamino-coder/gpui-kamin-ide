// Shared native and workspace page ingress. Views, delivery and invoke
// replies live in attached-views, view-feed, view-transport and page-invokes.
import type * as vscode from 'vscode'
import { ipcMain, type BrowserWindow, type WebContents } from '@kaminide/host-compat'
import { QUESTION_CHANNELS, type QuestionFrame } from '@kamin/bridge-client/transcript'
import type { Leaving } from '@kamin/bridge-client/host'
import type { DeliveryScope, HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import { AttachedViews, type ViewOptions, type WebviewRole } from './attached-views'
import { consoleTail } from './console-tail'
import { catchUp } from './catch-up'
import { clearDisplayedTab } from './displayed-tab'
import { recordBridgeOutbound } from './incident-diagnostics'
import type { NativeDrafts } from './main/ipc/drafts'
import type { NativeSubmissions } from './main/native-submissions'
import { answerOfChat, refusedToChat } from './one-chat'
import { fileSend, SubmissionOrder } from './main/sent-draft'
import type { TabManager } from './main/tab-manager'
import type { ConsoleKeys } from './main/typed-text'
import { PageInvokes, type InboundMessage, type PageInvokesOptions } from './page-invokes'
import { startReply } from './page-start'
import type { StartState } from './shared/types'
import { ViewFeed } from './view-feed'
import { ViewTransport } from './view-transport'

/** What the pages need of the chats. */
export type PageTabs = Pick<TabManager, 'getConnection' | 'acts' | 'tabListSnapshot' | 'activeSwitch'>

export interface PageHostOptions {
  /** Split frames larger than one page post (KaminIDE: 1 MiB). */
  partedPosts?: boolean
  recordInvoke?: PageInvokesOptions['record']
}

export class PageHost<Tabs extends PageTabs = TabManager> {
  protected disposed = false
  /** The window the handlers send through. */
  protected readonly sink: BrowserWindow
  protected readonly tabManager: Tabs
  /** What pages show besides transcripts, for every embedder: the delivery
   *  state of every message (receipts, the duplicate barrier, the terminal
   *  queue) and the question cards still waiting for an answer. The page only
   *  draws them; one that reloads, or was hidden, gets them back from here. */
  protected submissions?: NativeSubmissions
  /** Each chat's draft and the way a refused message goes back into it. */
  protected drafts?: NativeDrafts
  private readonly event: { sender: WebContents }
  protected readonly views = new AttachedViews(id => !!this.tabManager.getConnection(id))
  private readonly transport: ViewTransport
  private readonly feed: ViewFeed
  private readonly order = new SubmissionOrder(() => this.submissions?.delivery, () => this.drafts)
  private readonly invokes: PageInvokes

  constructor(tabs: (sink: BrowserWindow) => Tabs, options: PageHostOptions = {}) {
    const webContents: WebContents = {
      send: (channel, ...args) => { recordBridgeOutbound(channel, args); this.broadcast(channel, ...args) },
    }
    this.event = { sender: webContents }
    this.sink = { webContents, isDestroyed: () => this.disposed }
    this.transport = new ViewTransport(this.views, !!options.partedPosts)
    this.feed = new ViewFeed(this.views, this.transport, (view, hidden) => this.tabManager.acts.forgetTerminalView(view, hidden))
    this.invokes = new PageInvokes({
      send: (view, frame) => this.transport.send(view, frame), event: this.event, record: options.recordInvoke,
      instead: (view, msg) => refusedToChat(this.views.get(view), msg.channel),
      answer: (view, msg, handled) => this.answer(view, msg.channel, answerOfChat(this.views.get(view), msg.channel, handled)),
    })
    this.tabManager = tabs(this.sink)
  }

  getTabManager(): Tabs { return this.tabManager }
  getDrafts(): NativeDrafts | undefined { return this.drafts }
  waitingChats() { return this.submissions ? this.submissions.waitingChats() : [] }

  /** Attach a page. Each gets its own message listener; events go to every page
   *  that draws them, invoke replies to the page that asked. */
  attach(webview: vscode.Webview, role: WebviewRole = 'chat', options?: ViewOptions): vscode.Disposable {
    if (this.disposed) throw new Error('Bridge host is disposed')
    this.views.attach(webview, role, options)
    this.feed.attach(webview)
    this.invokes.attach(webview)
    const sub = webview.onDidReceiveMessage((raw) => this.onMessage(raw as InboundMessage, webview))
    return {
      dispose: () => {
        sub.dispose()
        this.views.detach(webview)
        this.invokes.detach(webview)
        this.feed.detach(webview)
        this.transport.close(webview)
        // Only a chat page reports which transcript is on screen: without the last
        // one no session is "showing", nor does the gap check wait for one.
        if (role === 'chat' && !this.views.chats().length) clearDisplayedTab()
      },
    }
  }

  dispose(leaving?: Leaving): void {
    if (this.disposed) return
    this.disposed = true
    this.stopServices(leaving)
    for (const view of this.views.all()) this.invokes.detach(view)
    this.transport.dispose()
    this.views.clear()
    this.submissions?.flush()
  }

  /** What the embedder's host runs behind the pages; they are still attached. */
  protected stopServices(_leaving?: Leaving): void {}

  /** A tracked page's visibility changed: what it missed follows a reveal. */
  setWebviewVisible(webview: vscode.Webview, visible: boolean): void {
    this.invokes.setHidden(webview, !visible)
    if (visible) void this.flushDeferredReplies(webview)
    this.feed.setVisible(webview, visible)
  }
  protected chatVisible(): boolean { return this.views.chats(true).some(view => this.feed.isVisible(view) && !this.feed.isStalled(view)) }

  flushDeferredReplies(webview: vscode.Webview): Promise<void> {
    return this.invokes.flush(webview)
  }

  protected folderChanged(): void { this.feed.folderChanged() }

  /** One frame to one page, behind everything sent to it before (view-transport.ts). */
  sendTo(view: vscode.Webview, frame: HostFrame): Promise<boolean> {
    return this.feed.give(view, frame)
  }

  /** An event to every page that draws it, as the handlers' `webContents.send`. */
  broadcast(channel: string, ...args: unknown[]): void {
    const frame = { kind: 'event', channel, args }
    // Rows first: told what they settle before that, a page drops its message too early.
    if (channel === 'jsonl-entries') return this.feed.post(frame), void this.submissions?.observe(frame)
    if (!this.submissions || channel !== 'session:submission') this.drafts?.observe(frame)
    if (this.submissions?.observe(frame, this.drafts) !== false) this.feed.post(frame)
  }

  /** What the catch-up of a revealed page with a gap is made of (SessionsBridge
   *  owns what "the active session" means). Set once at wiring time. */
  setResyncHandler(fn: (views: vscode.Webview[], shown: boolean) => void): void { this.feed.onNeeded = fn }
  /** What to do with a page that refused its catch-up MAX_FAILURES times. */
  setResyncStalledHandler(fn: (view: vscode.Webview) => void): void { this.feed.onStalled = fn }
  /** That page has caught up after all, or starts over. */
  setResyncRecoveredHandler(fn: (view: vscode.Webview) => void): void { this.feed.onRecovered = fn }
  /** An old warning may still be on screen after the panel recovered. */
  isResyncStalled(view: vscode.Webview): boolean { return this.feed.isStalled(view) }

  runResync(views: vscode.Webview[], produce: (send: (channel: string, ...args: unknown[]) => void) => void): void {
    this.feed.run(views, produce)
  }

  /** Where a catch-up of `views` goes instead of to every page. */
  catchUpSink(views: vscode.Webview[], syncId?: number): (channel: string, ...args: unknown[]) => void {
    return this.feed.sink(views, syncId)
  }

  byChat(views: readonly vscode.Webview[]): Map<string | undefined, vscode.Webview[]> { return this.views.byChat(views) }
  isChat(view: vscode.Webview): boolean { return this.views.get(view)?.role === 'chat' }
  needsTranscript(view: vscode.Webview): boolean { return this.views.renders(view, 'jsonl-entries') }
  readonly takeMissed: ViewFeed['takeMissed'] = views => this.feed.takeMissed(views)
  readonly readsPacks: ViewFeed['readsPacks'] = (view, waiting) => this.feed.readsPacks(view, waiting)
  readonly waitedFor: ViewFeed['waitedFor'] = views => this.feed.waitedFor(views)
  /** The question cards still waiting for an answer. */
  openQuestions(): QuestionFrame[] { return (this.submissions?.openQuestions() ?? []) as QuestionFrame[] }
  /** Every card without a receipt. */
  standingQuestions() { return this.submissions?.standingQuestions() }

  /** What a page that lost everything gets back besides its transcript: the
   *  questions still waiting, every message's delivery state and the latest
   *  state of each chat (activity, usage, title, MCP calls still waiting). */
  catchUpFrames(scope?: DeliveryScope): Array<{ channel: string; args: unknown[] }> {
    const latest = this.deliverySnapshot(scope).flatMap((frame) =>
      typeof frame.channel === 'string' && !QUESTION_CHANNELS.has(frame.channel)
        ? [{ channel: frame.channel, args: Array.isArray(frame.args) ? frame.args : [] }]
        : [],
    )
    return scope && 'receipts' in scope ? latest : [...this.openQuestions(), ...latest]
  }

  /** Every message's delivery state, the latest state of each chat and the
   *  questions still waiting, as frames for a page that lost everything. */
  deliverySnapshot(scope?: DeliveryScope): HostFrame[] {
    return this.submissions?.snapshot(scope) ?? []
  }

  /** What of a page's frame is handled; undefined drops it. An embedder whose
   *  pages give frames again after a restart decides here which go on. */
  protected inbound(msg: InboundMessage): InboundMessage | undefined {
    return msg
  }

  private async onMessage(raw: InboundMessage, source: vscode.Webview): Promise<void> {
    const msg = this.inbound(raw)
    if (!msg) return
    this.feed.forgetShown(source)
    this.pageReady(source)
    if (msg.kind === 'invoke-human-wait' || msg.kind === 'invoke-release' || msg.kind === 'invoke-diagnostic')
      return this.invokes.note(msg, source)
    if (typeof msg.channel !== 'string') return
    if (msg.kind === 'send' && refusedToChat(this.views.get(source), msg.channel)) return
    const args = Array.isArray(msg.args) ? msg.args : []
    if (msg.kind === 'invoke') return this.invokes.run(msg, args, source, this.order.before(msg.channel, args))
    if (msg.kind === 'send') return this.order.send(msg.channel, args, keys =>
      this.disposed ? keys?.notSent() : this.onSend(msg, args, source, keys))
  }

  /** A page's first message: it listens now. What it missed while loading and
   *  does not ask for itself (it asks for its transcripts) is caught up once. */
  private pageReady(view: vscode.Webview): void {
    const loading = this.views.ready(view)
    if (!loading) return
    this.feed.tellFolderChange(view)
    if (loading.missed) catchUp(this, [view], { list: true, switched: true, delivery: true })
  }

  private onSend(msg: InboundMessage, args: unknown[], source: vscode.Webview, keys?: ConsoleKeys): void | Promise<void> {
    if (!this.views.acceptsTerminal(source, msg.channel, args)) return keys?.notSent()
    if (msg.channel === 'pty-visible' && !this.feed.consoles.accepts(source, args[1])) return
    if (msg.channel === 'pty-drawn' && args[1] !== null && !this.feed.consoles.takesOutput(source)) return
    if (msg.channel === 'jsonl:request-replay' && !this.needsTranscript(source)) {
      if (this.views.get(source)?.console && this.feed.consoles.takesOutput(source))
        consoleTail(this.tabManager, args[0], frame => {
          if (this.feed.consoles.takesOutput(source)) void this.sendTo(source, frame)
        })
      return
    }
    // A message (or interrupt) is filed before it is handled (main/sent-draft.ts).
    const hasChat = (tabId: string) => !!this.tabManager.getConnection(tabId)
    const opening = msg.channel === 'jsonl:request-replay' && args[1] === 'open' && typeof args[0] === 'string'
    const emit = () => { ipcMain.emit(msg.channel, { ...this.viewEvent(source, opening), keys }, ...args) }
    if (this.submissions) {
      const result = fileSend(this.submissions, this.drafts, hasChat, msg.channel, args)
      if (typeof result !== 'boolean') return result.then(ok => { if (ok && !this.disposed) emit() })
      if (!result || this.disposed) return
    }
    emit()
    if (msg.channel !== 'jsonl:request-replay') return
    // A replay of everything is a page that lost everything (a reload): it
    // also gets back the questions still waiting for an answer.
    if (typeof args[0] !== 'string') catchUp(this, [source], { delivery: true })
    // A chat page shown one chat now gets that chat's receipts with its
    // history; it was sent only the shown chat's at start.
    else if (this.views.get(source)?.role === 'chat') catchUp(this, [source], { receipts: args[0] })
  }

  /** What a handler of a page's send gets: `view` names the sender (console
   *  flow), `to` answers that page alone, behind what it was sent before, and
   *  `replay` gives it one chat's transcript through the catch-up. */
  private viewEvent(view: vscode.Webview, cold = false) {
    const opening = cold && this.views.get(view)?.role === 'chat'
    return { ...this.event, view, to: this.catchUpSink([view]),
      replay: (tabId: string, mirrorPainted: boolean) =>
        catchUp(this, [view], { transcript: { tabId, source: 'replay', mirrorPainted, opening } }) }
  }

  private answer(view: vscode.Webview, channel: string | undefined, result: unknown): { result: unknown; after?: () => void } {
    if (channel !== 'view:start') return { result }
    this.feed.restarted(view)
    const event = this.viewEvent(view, true)
    return startReply({
      page: this.views.get(view),
      hasChat: tabId => !!this.tabManager.getConnection(tabId),
      catchUp: parts => catchUp(this, [view], parts),
      requestReplay: (tabId, replay = rest => rest) =>
        ipcMain.emit('jsonl:request-replay', { ...event, replay: replay(event.replay) }, tabId),
    }, result as StartState)
  }
}
