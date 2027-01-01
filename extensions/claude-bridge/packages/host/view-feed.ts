// Events to the pages: each goes to every page that draws its channel, a page
// that missed some (hidden, loading, refusing) is caught up, and a page that
// keeps refusing its catch-up is reported.
import type * as vscode from 'vscode'
import { QUESTION_CHANNELS } from '@kamin/bridge-client/transcript'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import type { AttachedViews } from './attached-views'
import { FolderChanges } from './folder-change'
import { ResyncTracker } from './resync-tracker'
import { HEAVY_SESSION_CHANNELS, RESYNC_ON_REVEAL_CHANNELS } from './view-channels'
import { CONSOLE_OUTPUT, ViewFrames, type Missed } from './view-frames'
import { ViewLists } from './view-lists'
import { ViewConsoles } from './view-consoles'
import { ViewResyncs } from './view-resyncs'
import { transportLog, type ViewTransport } from './view-transport'

type Views = vscode.Webview[]
type Send = (channel: string, ...args: unknown[]) => void

/** KaminIDE keeps the old picture of such a page off the screen (`KaminWebview`). */
const outdated = (view: vscode.Webview, missed: boolean) => { if ('outdated' in view) view.outdated = missed }

export class ViewFeed {
  /** Which pages are hidden, and which of them has a gap: recorded at the
   *  dropped send (ResyncTracker). */
  private readonly resync = new ResyncTracker<vscode.Webview>()
  // One resync per page at a time, judged as a whole (view-resyncs.ts): the
  // refused frames of a resync never start the next one, a single delivered
  // frame re-arms nothing, and a page that keeps refusing is reported.
  private readonly resyncs: ViewResyncs<vscode.Webview> = new ViewResyncs<vscode.Webview>(
    (views, shown) => {
      if (this.onNeeded) this.onNeeded(views, shown)
      else for (const view of views) this.resyncs.begin(view).produced()
    },
    view => {
      transportLog.warn('[bridge] a panel refused its catch-up repeatedly; it is reported as not responding')
      this.consoles.gone(view)
      this.onStalled?.(view)
    },
    undefined,
    view => { outdated(view, false) },
    (view, current) => {
      // No CLI waited for the console of a page that was given up.
      if (current) this.consoles.check(view)
      this.onRecovered?.(view)
    },
  )
  /** Console output and restated chat states a page does not need. */
  private readonly frames = new ViewFrames<vscode.Webview>()
  private readonly lists = new ViewLists<vscode.Webview>()
  // Window-scoped pages outlive a switch of the open folder; each is told once,
  // when shown, to re-read what came from the folder (folder-change.ts).
  private readonly folders = new FolderChanges<vscode.Webview>()
  readonly consoles: ViewConsoles

  /** Makes a catch-up for these pages, through `run`; `shown`: they have just come on the screen. */
  onNeeded: ((views: Views, shown: boolean) => void) | undefined
  /** A page refused its catch-up MAX_FAILURES times. */
  onStalled: ((view: vscode.Webview) => void) | undefined
  /** It took one after all, or its page starts over. */
  onRecovered: ((view: vscode.Webview) => void) | undefined

  /** `consoleGone`: the page draws no console a CLI could wait for. */
  constructor(
    private readonly views: AttachedViews,
    private readonly transport: ViewTransport,
    consoleGone: (view: vscode.Webview, hidden: boolean) => void,
  ) {
    this.consoles = new ViewConsoles(transport,
      view => views.has(view) && this.isVisible(view) && !this.isStalled(view), consoleGone)
  }

  attach(view: vscode.Webview): void {
    this.folders.attach(view)
    // A page attached after the server's early replay (the side panels resolve
    // late) missed all of it, and no dropped send marked it: it did not exist
    // yet. Stale at once, its first reveal catches it up. One that is still
    // loading asks for its transcripts itself; the customize sections show none.
    const page = this.views.get(view)
    if (page?.role !== 'customize' && !page?.loading) this.resync.markStale(view)
  }

  detach(view: vscode.Webview): void {
    // A torn-down page left behind as "hidden" would keep going stale forever.
    this.resync.forget(view)
    this.lists.forget(view)
    this.resyncs.forget(view)
    this.consoles.gone(view)
  }

  isVisible(view: vscode.Webview): boolean {
    return !this.resync.isHidden(view)
  }

  /** One frame to one page, behind everything sent to it before. */
  async give(view: vscode.Webview, frame: HostFrame): Promise<boolean> {
    const ticket = this.lists.sending(view, frame)
    let accepted = false
    try {
      accepted = await this.transport.send(view, frame)
      if (accepted) this.heard(view)
      return accepted
    } finally {
      if (!accepted && ticket && this.lists.refused(view, ticket)) this.delivered(view, true, false, frame)
    }
  }

  /** The page said something. What it did may have changed what it shows of a chat's state. */
  forgetShown(view: vscode.Webview): void {
    this.frames.forget(view)
    this.heard(view)
  }

  /** A page that hung, or slept with the computer, and was given up is there again.
   *  It is caught up once, whatever it took or said meanwhile. */
  private heard(view: vscode.Webview): void {
    if (this.isStalled(view) && this.isVisible(view)) this.resyncs.heard(view)
  }

  /** The page starts over: the resyncs of its previous document are done with. */
  restarted(view: vscode.Webview): void {
    this.resyncs.reset(view)
    outdated(view, false)
    this.lists.forget(view)
    this.consoles.gone(view)
    this.consoles.check(view)
  }

  isStalled(view: vscode.Webview): boolean {
    return this.resyncs.stalled(view)
  }

  setVisible(view: vscode.Webview, visible: boolean): void {
    this.frames.forget(view)
    // Its resync bookkeeping starts over: a panel reported as not responding is tried again.
    if (this.resync.isHidden(view) !== !visible) {
      const gap = this.resyncs.reset(view)
      if (visible ? this.frames.waits(view, this.views.get(view)?.one?.chat()) : gap) this.resync.markStale(view)
      // It leaves the screen behind: its next reveal must not show that picture.
      if (!visible && gap) outdated(view, true)
    }
    const revealing = this.resync.isHidden(view) && visible
    const due = this.resync.setVisible(view, visible)
    this.consoles.visibility(view, visible, revealing)
    if (!visible) return
    this.tellFolderChange(view)
    for (const frame of this.frames.takeStates(view, due)) void this.transport.send(view, frame).then(ok => ok || this.frames.miss(view, frame))
    if (due) this.resyncs.need(view, true)
  }

  /** The open folder changed: the pages re-read what came from it. */
  folderChanged(): void {
    this.folders.next()
    for (const view of this.views.all()) this.tellFolderChange(view)
  }

  /** FolderChanges remembers the newest switch until the page is ready and shown. */
  tellFolderChange(view: vscode.Webview): void {
    const page = this.views.get(view)
    // The page of one chat shows nothing of the folder that is open now.
    if (page?.loading || page?.one) return
    // Through the page's ordered queue, so it never overtakes a catch-up.
    this.folders.deliver(view, this.resync.isHidden(view), frame => this.transport.send(view, frame as HostFrame))
  }

  /** The chats `views` missed something of since the last catch-up. */
  takeMissed(views: readonly vscode.Webview[]): Missed {
    return this.frames.takeMissed(views)
  }

  /** The page reads packed frames, and shows these messages as on their way. */
  readsPacks(view: vscode.Webview, waiting: ReadonlyArray<[tabId: string, id: string]>): void {
    this.views.saidPacks(view)
    for (const [tabId, id] of waiting) this.frames.waitsFor(view, tabId, id)
  }

  /** Which messages that are over `views` still wait for; undefined: an older page is told of every one. */
  waitedFor(views: readonly vscode.Webview[]): ((tabId: string, id: string) => boolean) | undefined {
    if (!views.every(view => this.views.readsPacks(view))) return undefined
    return (tabId, id) => views.some(view => this.frames.waits(view, tabId, id))
  }

  /** One frame to every page that draws it. */
  post(sent: HostFrame): void {
    const channel = typeof sent.channel === 'string' ? sent.channel : ''
    // A card a hidden page missed is caught up from the open questions.
    const resyncable = HEAVY_SESSION_CHANNELS.has(channel) || RESYNC_ON_REVEAL_CHANNELS.has(channel) || QUESTION_CHANNELS.has(channel)
    const args = sent.kind === 'event' && Array.isArray(sent.args) ? sent.args as unknown[] : undefined
    if (args) this.frames.observe(channel, args)
    for (const view of this.views.all()) {
      if (args && channel === 'tab:closed') this.frames.forgetChat(view, args[0])
      const frame = this.views.renders(view, channel) && this.views.meant(view, sent)
      if (!frame) continue
      // Without hooks, pages infer prompt state from the console output.
      if (args && channel === CONSOLE_OUTPUT && !this.views.drawsConsole(view) && !this.frames.outputNeeded(args[0])) continue
      if (this.views.withheld(view, resyncable)) continue
      // The host would refuse this send anyway, so skip the clone and remember
      // the gap. Only what a reveal can replay makes a page stale: a dropped
      // one-shot (toast, dialog) must not latch a full replay on every reveal.
      if (this.resync.isHidden(view)) {
        if (this.lists.has(view, frame)) continue
        if (resyncable) this.missedBy(view, frame)
        else {
          this.frames.miss(view, frame)
          // No catch-up brings a word of its chat; the next list does, if it is the same or not.
          const chat = this.views.get(view)?.one?.chat()
          if (!chat || args?.[0] === chat) this.lists.invalidate(view)
        }
        continue
      }
      if (args && !this.frames.admit(view, channel, args)) continue
      const settled = this.delivery(view, frame, resyncable)
      void this.transport.send(view, this.views.shown(view, this.frames.tells(view, frame))).then(settled, () => settled(false))
    }
  }

  /** A sender that reaches only `views` (each still attached, shown and of a
   *  role that draws the channel), in order, paced by what each page takes. Live
   *  events sent after a catch-up wait behind it in the page's queue. */
  sink(views: Views, syncId?: number): Send {
    for (const view of views) this.frames.forget(view)
    return (channel, ...args) => {
      const sent = { kind: 'event', channel, args, ...(syncId === undefined ? {} : { syncId }) } as HostFrame
      for (const view of views) {
        const frame = this.reaching(view, sent)
        if (frame) this.transport.stream(view, this.views.shown(view, frame), this.delivery(view, frame, true))
      }
    }
  }

  /** One resync of `views`: `produce` sends its frames through the given sink
   *  (synchronously, as catchUp does). Each page's frames are judged together. */
  run(views: Views, produce: (send: Send) => void): void {
    // SessionsBridge batches requests for 300 ms. A hide, reload or detach
    // can cancel the last request before that timer fires.
    const active = views.filter(view => this.views.has(view) && this.resyncs.requested(view))
    if (!active.length) return
    for (const view of active) this.frames.forget(view)
    const runs = new Map(active.map(view => [view, this.resyncs.begin(view)] as const))
    try {
      produce((channel, ...args) => {
        const sent = { kind: 'event', channel, args } as HostFrame
        for (const [view, run] of runs) {
          const frame = this.reaching(view, sent)
          if (!frame) continue
          run.sent()
          const ticket = this.lists.sending(view, frame)
          this.transport.stream(view, this.views.shown(view, frame), accepted => {
            if (!accepted && ticket && !this.lists.refused(view, ticket)) { run.settled(true); return }
            if (accepted) this.frames.took(view, frame)
            else this.frames.miss(view, frame)
            if (!run.current()) return
            this.consoles.delivered(view, accepted)
            run.settled(accepted)
          }, run.current)
        }
      })
    } finally {
      for (const run of runs.values()) run.produced()
    }
  }

  /** The catch-up frame as it can go to the page now; a missed one is remembered. */
  private reaching(view: vscode.Webview, sent: HostFrame): HostFrame | undefined {
    const frame = this.views.meant(view, sent)
    if (!frame || !this.views.renders(view, String(frame.channel)) || this.views.withheld(view, true)) return
    if (!this.resync.isHidden(view)) return this.frames.tells(view, frame)
    this.missedBy(view, frame)
  }

  /** A resyncable frame did not reach the page: its next reveal catches it up. */
  private missedBy(view: vscode.Webview, frame: HostFrame): void {
    this.frames.miss(view, frame)
    this.resync.markStale(view)
    if (this.resync.isHidden(view)) outdated(view, true)
  }

  private delivery(view: vscode.Webview, frame: HostFrame, resyncable: boolean) {
    const ticket = this.lists.sending(view, frame)
    return (accepted: boolean) => {
      if (!accepted && ticket && !this.lists.refused(view, ticket)) return
      this.delivered(view, resyncable, accepted, frame)
    }
  }

  private delivered(view: vscode.Webview, resyncable: boolean, accepted: boolean, frame: HostFrame): void {
    if (!this.views.has(view)) return
    if (accepted) {
      this.consoles.delivered(view, true)
      this.frames.took(view, frame)
      this.heard(view)
      return
    }
    this.frames.forget(view)
    if (!resyncable) {
      this.frames.miss(view, frame)
      transportLog.warn('[bridge] one-shot webview delivery refused')
      return
    }
    this.missedBy(view, frame)
    // The page missed output: no CLI waits for it until it reports again.
    this.consoles.delivered(view, false)
    // A panel reported as not responding keeps the mark for its next reveal.
    if (this.resync.isHidden(view) || !this.resyncs.takes(view)) return
    // This resync consumes the stale mark (or the one under way, told of more).
    this.resync.setVisible(view, true)
    this.resyncs.need(view)
  }
}
