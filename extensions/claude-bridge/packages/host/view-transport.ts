// Putting frames into pages: one ordered queue per page, frames larger than one
// post in parts, and a log line for every refused post.
import { Console } from 'node:console'
import type * as vscode from 'vscode'
import { postsFor } from '@kamin/bridge-contracts/message-parts'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import { eventForView } from '@kamin/bridge-submissions'
import type { AttachedViews } from './attached-views'
import { ViewOutbox } from './view-outbox'

/** KaminIDE gives up on a post its page did not acknowledge after 10 s; a
 *  refusal that took about that long is that deadline. */
const ACK_WAIT_MS = 9_000

// The global console is captured into logs:entry. Reporting a failed delivery
// there would send another failing delivery, including asynchronous refusals.
export const transportLog = new Console({ stdout: process.stderr, stderr: process.stderr })

/** A receipt without its text; every other frame as it is. */
function frameForView(frame: HostFrame): HostFrame {
  return frame.kind === 'event' && frame.channel === 'session:submission' && Array.isArray(frame.args)
    ? { ...frame, args: eventForView(frame.channel, frame.args) } : frame
}

interface ViewQueue {
  box: ViewOutbox
  /** Frames whose post failed, as opposed to one the page refused. */
  failed: WeakSet<object>
}

export class ViewTransport {
  private closed = false
  // Live events, invoke replies and a catch-up reach a page in the order they
  // were sent, and a catch-up is produced as the page takes it.
  private readonly queues = new Map<vscode.Webview, ViewQueue>()
  /** Per page, the frame still going out in parts: what comes after it waits,
   *  so the page sees frames in the order they were sent. */
  private readonly partedTails = new WeakMap<vscode.Webview, Promise<void>>()

  /** `partedPosts`: the host bounds one post (KaminIDE: 1 MiB). */
  constructor(private readonly views: AttachedViews, private readonly partedPosts: boolean) {}

  /** One frame to one page, behind everything sent to it before. Resolves with
   *  whether the page took it (false: refused, a hidden page); rejects when its
   *  transport failed. */
  async send(view: vscode.Webview, frame: HostFrame): Promise<boolean> {
    const { box, failed } = this.queue(view)
    const accepted = await box.post(frame)
    if (!accepted && failed.delete(frame)) throw new Error('View delivery failed')
    return accepted
  }

  /** A frame of a catch-up, paced by what the page takes. */
  stream(view: vscode.Webview, frame: HostFrame, settled: (accepted: boolean) => void, current?: () => boolean): void {
    this.queue(view).box.stream(function* () { yield frameForView(frame) }(), settled, current)
  }

  close(view: vscode.Webview): void {
    this.queues.get(view)?.box.close()
    this.queues.delete(view)
  }

  dispose(): void {
    this.closed = true
    for (const view of [...this.queues.keys()]) this.close(view)
  }

  private queue(view: vscode.Webview): ViewQueue {
    const known = this.queues.get(view)
    if (known) return known
    const failed = new WeakSet<object>()
    const fail = (frame: object): false => { failed.add(frame); return false }
    const box = new ViewOutbox(frame => {
      try { return this.deliver(view, frame).catch(() => fail(frame)) } catch { return Promise.resolve(fail(frame)) }
    }, () => this.views.readsPacks(view))
    const queue = { box, failed }
    // A page that is gone (a late reply) gets no queue kept for it.
    if (this.views.has(view)) this.queues.set(view, queue)
    return queue
  }

  /** What a page gets of a frame: receipts without the message text (the host
   *  ledgers keep it; a status change must not cost the size of the message),
   *  and on a host that bounds posts any frame over one post in parts, in
   *  order, each after the one before was taken. The rule is the size, never
   *  the channel: KaminIDE refuses a post over 1 MiB at once, and a frame it
   *  refuses is refused again on every catch-up (one turn of 11 parallel 92 KB
   *  reads made 1.05-1.45 MB transcript frames, live 10.12). */
  private async deliver(view: vscode.Webview, frame: HostFrame): Promise<boolean> {
    const shown = frameForView(frame)
    const posts = this.partedPosts ? postsFor(shown) : [shown]
    if (!posts.length) return false
    const before = this.partedTails.get(view)
    if (!before && posts.length === 1) return this.post(view, frame, posts[0], posts.length)
    const run = (async () => {
      await before
      for (const post of posts) if (!(await this.post(view, frame, post, posts.length))) return false
      return true
    })()
    const tail = run.then(() => {}, () => {})
    this.partedTails.set(view, tail)
    void tail.then(() => { if (this.partedTails.get(view) === tail) this.partedTails.delete(view) })
    return run
  }

  /** One post to a page; a refusal is logged with what it was and why, so a
   *  page left without its frames is explained by the log (10.12: a reloaded
   *  chat stayed on "Restoring your session..." with 20 refusals and no reason). */
  private async post(view: vscode.Webview, frame: HostFrame, post: unknown, parts: number): Promise<boolean> {
    const started = Date.now()
    const accepted = await view.postMessage(post)
    if (!accepted) {
      const waitMs = Date.now() - started
      try {
        transportLog.warn(`[bridge] post refused ${JSON.stringify({
          role: this.views.get(view)?.role, channel: frame.kind === 'event' ? frame.channel : undefined, kind: frame.kind,
          parts, chars: JSON.stringify(post)?.length, waitMs, reason: this.refusalReason(view, waitMs),
        })}`)
      } catch { /* the log never changes the delivery */ }
    }
    return accepted
  }

  /** Why a post may have been refused, as far as this host can tell. */
  private refusalReason(view: vscode.Webview, waitMs: number): string {
    if (this.closed) return 'closing'
    if (!this.views.has(view)) return 'no document'
    return waitMs >= ACK_WAIT_MS ? 'deadline' : 'refused at once (quota or a failed document)'
  }
}
