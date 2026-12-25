// A window-scoped page (chat, console, agents, tools, plan, todos) outlives a
// switch of the project folder: the shell keeps the page and only its data
// changes. Every switch is numbered; each attached view is told once, when it
// is shown, so a view hidden during the switch learns of it on its next reveal.
// The page answers by re-reading everything a cold start reads, so nothing
// derived from the previous folder stays on screen.

import { pageEventFrame, type PageEventFrame } from '@kamin/bridge-contracts/page-events'

export const FOLDER_CHANGED = 'workspace:folder-changed'

export class FolderChanges<V extends object> {
  private epoch = 0
  private readonly seen = new WeakMap<V, number>()

  /** A view attached now reads the current folder on its own cold start. */
  attach(view: V): void {
    this.seen.set(view, this.epoch)
  }

  /** The folder changed: returns the new switch number. */
  next(): number {
    return ++this.epoch
  }

  /** Tells `view` about the latest switch unless it already knows or is hidden.
   *  `post` resolves whether the view took the frame; a refused one is retried
   *  on the next call. */
  deliver(view: V, hidden: boolean, post: (frame: PageEventFrame<typeof FOLDER_CHANGED>) => PromiseLike<boolean> | boolean): void {
    const epoch = this.epoch
    if (hidden || (this.seen.get(view) ?? 0) >= epoch) return
    this.seen.set(view, epoch)
    let taken: Promise<boolean>
    try {
      taken = Promise.resolve(post(pageEventFrame(FOLDER_CHANGED, epoch)))
    } catch {
      taken = Promise.resolve(false)
    }
    void taken.then(
      (ok) => { if (!ok && this.seen.get(view) === epoch) this.seen.set(view, epoch - 1) },
      () => { if (this.seen.get(view) === epoch) this.seen.set(view, epoch - 1) },
    )
  }
}
