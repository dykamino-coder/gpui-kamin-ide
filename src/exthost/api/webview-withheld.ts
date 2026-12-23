// What a hidden view was not given. VS Code delivers nothing to a hidden view,
// so the page's last picture stops being true while it is off screen. The shell
// draws that picture when the view is shown again, unless it knows better: it is
// told once per hiding that something was withheld.
import { refusedLog } from "./webview-transport-log.js"
import type { Broadcast } from "./webview-types.js"

export class WithheldPosts {
  private refused = 0
  private told = false

  constructor(private readonly broadcast: Broadcast, private readonly id: string, private readonly owner: string) {}

  /** The page misses something, posted to it or not: an extension that keeps a
   *  hidden view's messages to itself says so through `webview.noteWithheld`. */
  note(): void {
    if (this.told) return
    this.told = true
    try { this.broadcast("kamin:webview:outdated", { id: this.id, owner: this.owner }) } catch { /* no shell: nothing is drawn */ }
  }

  /** A post refused: to a hidden view by VS Code's rule, or by a view another
   *  one replaced. Said in the log like the queue's refusals: the first, then at
   *  10, 100... */
  refuse(document: string, current: boolean): Promise<boolean> {
    if (current) this.note()
    const reason = current ? "view hidden" : "view not current"
    const refused = ++this.refused
    if (/^10*$/.test(String(refused))) refusedLog(this.id, this.owner, document, reason, refused > 1 ? { refused } : {})
    return Promise.resolve(false)
  }

  /** The view was shown or hidden: a new count, and the next loss is told again. */
  reset(): void {
    this.refused = 0
    this.told = false
  }
}
